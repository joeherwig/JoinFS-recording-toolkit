// The JFS2 container: magic, blocks, records, index and footer (JoinFS/docs/recording/jfs2/format-spec.md §1-§6, §8).
// Records are opaque here (kind id, track, time, bytes); src/jfs2-codec.js gives the kinds their meaning.
// All times are microseconds as Numbers - exact up to 2^53, which covers both recording times and StartUtc.

export const MAGIC = Uint8Array.of(0xfa, 0x00, 0x4a, 0x46, 0x53, 0x32, 0x0d, 0x0a);
const END_MAGIC = Uint8Array.of(0x4a, 0x46, 0x53, 0x32, 0x45, 0x4e, 0x44, 0x0a); // "JFS2END\n"
const FOOTER_SIZE = 20;
const CHUNK_HEAD_SIZE = 30;
const MAX_LENGTH = 64 * 1024 * 1024;
const BLOCK = { HEADER: 1, SCHEMA: 2, CHUNK: 3, INDEX: 4, ATTACH: 5 };

export class Jfs2Error extends Error {
  constructor(message, code) { super(message); this.name = 'Jfs2Error'; this.code = code; }
}

export function isJfs2(u8) {
  return u8.length >= MAGIC.length && MAGIC.every((b, i) => u8[i] === b);
}

// ---- primitives -------------------------------------------------------------

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

/** A growable little-endian byte buffer. */
export class ByteWriter {
  constructor(capacity = 256) { this._buf = new Uint8Array(capacity); this._dv = new DataView(this._buf.buffer); this.length = 0; }

  _reserve(n) {
    const need = this.length + n;
    if (need > this._buf.length) {
      const next = new Uint8Array(Math.max(need, this._buf.length * 2));
      next.set(this._buf.subarray(0, this.length));
      this._buf = next;
      this._dv = new DataView(next.buffer);
    }
    const at = this.length;
    this.length = need;
    return at;
  }

  u8(v) { const at = this._reserve(1); this._buf[at] = v; return this; }
  u16(v) { const at = this._reserve(2); this._dv.setUint16(at, v, true); return this; }
  i16(v) { const at = this._reserve(2); this._dv.setInt16(at, v, true); return this; }
  u32(v) { const at = this._reserve(4); this._dv.setUint32(at, v >>> 0, true); return this; }
  i32(v) { const at = this._reserve(4); this._dv.setInt32(at, v, true); return this; }
  i64(v) { const at = this._reserve(8); this._dv.setBigInt64(at, BigInt(v), true); return this; }
  f32(v) { const at = this._reserve(4); this._dv.setFloat32(at, v, true); return this; }
  f64(v) { const at = this._reserve(8); this._dv.setFloat64(at, v, true); return this; }
  bytes(b) { const at = this._reserve(b.length); this._buf.set(b, at); return this; }
  varint(v) {
    let n = v;
    while (n >= 0x80) { this.u8((n % 0x80) | 0x80); n = Math.floor(n / 0x80); }
    return this.u8(n);
  }
  zigzag(v) { return this.varint(v >= 0 ? v * 2 : -v * 2 - 1); }
  /** A container string: varint byte count, UTF-8 (spec §1.2). */
  string(s) { const b = encoder.encode(s || ''); return this.varint(b.length).bytes(b); }
  /** The bytes written so far (a view - copy it before writing more). */
  view() { return this._buf.subarray(0, this.length); }
  take() { return this._buf.slice(0, this.length); }
}

/** Bounds-checked reader; running past the end throws Jfs2Error('eof'). */
export class ByteReader {
  constructor(u8, pos = 0) { this.u8a = u8; this._dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); this.pos = pos; }
  get remaining() { return this.u8a.length - this.pos; }
  _need(n) {
    if (n > this.remaining) throw new Jfs2Error('Unexpected end of data.', 'eof');
    const at = this.pos;
    this.pos += n;
    return at;
  }
  u8() { return this.u8a[this._need(1)]; }
  u16() { return this._dv.getUint16(this._need(2), true); }
  i16() { return this._dv.getInt16(this._need(2), true); }
  u32() { return this._dv.getUint32(this._need(4), true); }
  i32() { return this._dv.getInt32(this._need(4), true); }
  i64() { return Number(this._dv.getBigInt64(this._need(8), true)); }
  f32() { return this._dv.getFloat32(this._need(4), true); }
  f64() { return this._dv.getFloat64(this._need(8), true); }
  bytes(n) { const at = this._need(n); return this.u8a.subarray(at, at + n); }
  varint() {
    let v = 0, scale = 1;
    for (let i = 0; i < 10; i++) {
      const b = this.u8();
      v += (b & 0x7f) * scale;
      if (!(b & 0x80)) return v;
      scale *= 0x80;
    }
    throw new Jfs2Error('A number is longer than 10 bytes.', 'varint');
  }
  zigzag() { const v = this.varint(); return v % 2 ? -(v + 1) / 2 : v / 2; }
  string() { return decoder.decode(this.bytes(this.varint())); }
}

// ---- Deflate ----------------------------------------------------------------

async function pipe(bytes, transform, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); throw new Jfs2Error('Decompressed data is too large.', 'tooLarge'); }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const deflate = (bytes) => pipe(bytes, new CompressionStream('deflate-raw'), Infinity);
const inflate = (bytes, limit) => pipe(bytes, new DecompressionStream('deflate-raw'), limit);

// ---- writing ----------------------------------------------------------------

function block(type, body) {
  const w = new ByteWriter(body.length + 9);
  w.u8(type).u32(body.length).bytes(body);
  const crc = crc32(w.view());
  return w.u32(crc).take();
}

/**
 * Assembles a finished file block by block. The caller owns the record policy (chunking, snapshots, track lifecycle).
 * A record is `{ kind, track, time, body }`.
 */
export class ContainerWriter {
  /** @param {{startUtc: number, metadata: [string, string][]}} header */
  constructor({ startUtc, metadata }) {
    this._parts = [MAGIC];
    this._offset = MAGIC.length;
    this._chunks = [];
    const body = new ByteWriter();
    body.u8(1).u8(0).u32(0).u32(0).i64(startUtc).varint(metadata.length);
    for (const [key, value] of metadata) body.string(key).string(value);
    this._push(block(BLOCK.HEADER, body.view()));
  }

  _push(bytes) { this._parts.push(bytes); this._offset += bytes.length; }

  schema(kindId, name, version) {
    this._push(block(BLOCK.SCHEMA, new ByteWriter().varint(kindId).string(name).u8(version).view()));
  }

  attach(name, mediaType, bytes) {
    this._push(block(BLOCK.ATTACH, new ByteWriter().string(name).string(mediaType).bytes(bytes).view()));
  }

  async chunk({ tMin, tMax, keyframe, snapshot = [], records, compress }) {
    const payload = new ByteWriter(4096);
    for (const run of [snapshot, records]) {
      let previous = tMin;
      for (const r of run) {
        payload.varint(r.kind).varint(r.track).zigzag(r.time - previous).varint(r.body.length).bytes(r.body);
        previous = r.time;
      }
    }
    let stored = payload.view();
    let compression = 0;
    if (compress) {
      const packed = await deflate(stored);
      if (packed.length < stored.length) { stored = packed; compression = 1; }
    }
    const body = new ByteWriter(stored.length + CHUNK_HEAD_SIZE);
    body.i64(tMin).i64(tMax).u8(keyframe ? 1 : 0).u8(compression).u32(snapshot.length).u32(records.length).u32(payload.length).bytes(stored);
    this._chunks.push({ offset: this._offset, tMin, tMax, flags: keyframe ? 1 : 0 });
    this._push(block(BLOCK.CHUNK, body.view()));
  }

  /** Writes the Index and Footer and returns the file. `tracks`: `[{ id, first, last, callsign, model }]`. */
  finish(tracks) {
    const body = new ByteWriter(1024);
    body.varint(this._chunks.length);
    for (const c of this._chunks) body.i64(c.offset).i64(c.tMin).i64(c.tMax).u8(c.flags);
    body.varint(tracks.length);
    for (const t of tracks) body.varint(t.id).i64(t.first).i64(t.last).string(t.callsign).string(t.model);
    const indexOffset = this._offset;
    this._push(block(BLOCK.INDEX, body.view()));
    const offset = new ByteWriter(8).i64(indexOffset).take();
    this._push(new ByteWriter(FOOTER_SIZE).bytes(offset).u32(crc32(offset)).bytes(END_MAGIC).take());

    const out = new Uint8Array(this._offset);
    let at = 0;
    for (const p of this._parts) { out.set(p, at); at += p.length; }
    return out;
  }
}

// ---- reading ----------------------------------------------------------------

function hasFooter(u8) {
  if (u8.length < MAGIC.length + FOOTER_SIZE) return false;
  const footer = u8.subarray(u8.length - FOOTER_SIZE);
  if (!END_MAGIC.every((b, i) => footer[12 + i] === b)) return false;
  return new ByteReader(footer, 8).u32() === crc32(footer.subarray(0, 8));
}

function parseRecords(payload, tMin, snapshotCount, total, kinds) {
  const r = new ByteReader(payload);
  const records = [];
  let previous = tMin;
  try {
    for (let i = 0; i < total; i++) {
      if (i === snapshotCount) previous = tMin;
      const kind = r.varint(), track = r.varint(), delta = r.zigzag();
      const body = r.bytes(r.varint());
      if (!kinds.has(kind)) return { records, complete: false };
      previous += delta;
      records.push({ kind, track, time: previous, body, snapshot: i < snapshotCount });
    }
  } catch (err) {
    if (!(err instanceof Jfs2Error)) throw err;
    return { records, complete: false };
  }
  return { records, complete: true };
}

/**
 * Reads a whole file, finished or not. Damage is collected, not thrown (spec §8.2): a chunk after a lost block has
 * `precededByGap`, and a chunk whose records stop parsing has `complete: false`. Throws Jfs2Error only for files
 * that cannot be read at all.
 */
export async function readContainer(u8) {
  if (!isJfs2(u8)) throw new Jfs2Error('This is not a JFS2 recording.', 'magic');
  const finished = hasFooter(u8);
  const end = finished ? u8.length - FOOTER_SIZE : u8.length;
  const kinds = new Map();
  const chunks = [];
  const attachments = new Map();
  const damage = [];
  let header = null;
  let gap = false;
  let pos = MAGIC.length;

  while (pos < end) {
    const r = new ByteReader(u8.subarray(0, end), pos);
    if (r.remaining < 9) { damage.push('the file ends in the middle of a block'); break; }
    const type = r.u8(), length = r.u32();
    if (length > MAX_LENGTH || length + 4 > r.remaining) { damage.push('the file ends in the middle of a block or a block length is damaged'); break; }
    const body = r.bytes(length);
    const crcOk = r.u32() === crc32(u8.subarray(pos, pos + 5 + length));
    const at = pos;
    pos = r.pos;

    if (!header) {
      if (type !== BLOCK.HEADER || !crcOk) throw new Jfs2Error('The recording header is damaged.', 'header');
      const h = new ByteReader(body);
      const major = h.u8();
      h.u8(); // minor: higher minor versions are readable
      const required = h.u32();
      h.u32();
      if (major !== 1 || required !== 0) throw new Jfs2Error('This recording needs a newer version of the toolkit.', 'version');
      const startUtc = h.i64();
      const metadata = [];
      const count = h.varint();
      for (let i = 0; i < count; i++) metadata.push([h.string(), h.string()]);
      header = { startUtc, metadata };
      continue;
    }
    if (type !== BLOCK.SCHEMA && type !== BLOCK.CHUNK && type !== BLOCK.ATTACH) continue; // Index and unknown blocks
    if (!crcOk) { damage.push(`a block at byte ${at} is damaged`); gap = true; continue; }

    try {
      const b = new ByteReader(body);
      if (type === BLOCK.SCHEMA) {
        const id = b.varint();
        kinds.set(id, { name: b.string(), version: b.u8() });
      } else if (type === BLOCK.ATTACH) {
        const name = b.string();
        b.string();
        attachments.set(name, b.bytes(b.remaining));
      } else {
        const tMin = b.i64();
        b.i64(); // tMax
        const keyframe = (b.u8() & 1) === 1;
        const compression = b.u8();
        const snapshotCount = b.u32(), recordCount = b.u32(), uncompressed = b.u32();
        let payload = b.bytes(b.remaining);
        if (compression > 1 || uncompressed > MAX_LENGTH) throw new Jfs2Error('unknown compression', 'compression');
        if (compression === 1) payload = await inflate(payload, uncompressed);
        if (payload.length !== uncompressed) throw new Jfs2Error('wrong length', 'length');
        const parsed = parseRecords(payload, tMin, snapshotCount, snapshotCount + recordCount, kinds);
        if (!parsed.complete) damage.push(`a chunk at byte ${at} is only partly readable`);
        chunks.push({ keyframe, precededByGap: gap, ...parsed });
        gap = false;
      }
    } catch {
      // a Jfs2Error from the checks above, or the browser's error for bad Deflate data
      damage.push(`a block at byte ${at} is damaged`);
      gap = true;
    }
  }
  if (!header) throw new Jfs2Error('The recording header is missing.', 'header');
  return { header, kinds, chunks, attachments, damage, finished };
}
