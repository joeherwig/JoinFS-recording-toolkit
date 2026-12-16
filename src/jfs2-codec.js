// JFS2 record kinds <-> the app's track model (format-spec.md §5-§7; the bodies are the JFP2 codecs,
// JoinFS/JoinFS.Messages/Codecs/*.cs).
//
// The track model keeps variables and events as rows with a payload (see src/frame-types.js), so trim, the event
// editor and the other tools work on it independently of the file format. This module translates both ways.
// The file stores radians and metres; the model keeps angles in degrees.

import { ByteReader, ByteWriter, ContainerWriter, Jfs2Error, readContainer } from './jfs2-container.js';
import { FRAME_TYPE } from './frame-types.js';
import { buildVariableFrame, parseVariableFrame } from './track-clip.js';
import { deriveEvents } from './track-variables.js';
import { VARIABLE_NAMES } from './variables.js';

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

const CHUNK_SPAN_US = 2_000_000;
const CHUNKS_PER_KEYFRAME = 5;
const MAX_ENTRIES = 255;
const STRING_LIMIT = 256;
const VARIABLE_NAMES_FILE = 'variable-names.txt';
const APP_NAME = 'JoinFS Recording Toolkit';

/** Kind name -> the file-local id this writer binds (all version 1). */
const KIND = { 'track-open': 1, 'track-close': 2, identity: 3, position: 4, 'object-position': 5, variables: 6, event: 7 };

// value kinds of a `variables` entry, and the model row type each one goes to
const VALUE = { INT32: 0, FLOAT32: 1, STRING: 2 };
const ROW_OF_VALUE = [FRAME_TYPE.INTEGER_VARIABLES, FRAME_TYPE.FLOAT_VARIABLES, FRAME_TYPE.STRING8_VARIABLES];

/** The identity strings in body order with their byte limits (protocol.md §9.7). */
const IDENTITY_STRINGS = [
  ['callsign', 32], ['model', 256], ['livery', 256], ['icaoType', 8], ['icaoAirline', 8],
  ['registration', 32], ['flightNumber', 16], ['classCode', 16], ['wtc', 8],
];
/** The identity fields a track carries itself, so an edit there overrides what the file said. */
const TRACK_IDENTITY_FIELDS = ['callsign', 'model', 'livery', 'icaoType', 'icaoAirline'];

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

/** `s` as UTF-8, cut to at most `limit` bytes at a character boundary. */
function utf8(s, limit) {
  const bytes = encoder.encode(s || '');
  if (bytes.length <= limit) return bytes;
  let end = limit;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end);
}

// ---- bodies -----------------------------------------------------------------

export function decodeIdentity(body) {
  const r = new ByteReader(body, 4); // ObjectId is not authoritative
  const flags = r.u8();
  const identity = { isAircraft: !!(flags & 1), isPlane: !!(flags & 2), classConfirmed: !!(flags & 4), typeRole: r.u8() };
  for (const [key] of IDENTITY_STRINGS) identity[key] = decoder.decode(r.bytes(r.u16()));
  return identity;
}

export function encodeIdentity(identity, trackId) {
  const w = new ByteWriter();
  w.u32(trackId).u8((identity.isAircraft ? 1 : 0) | (identity.isPlane ? 2 : 0) | (identity.classConfirmed ? 4 : 0)).u8(identity.typeRole || 0);
  for (const [key, limit] of IDENTITY_STRINGS) {
    const b = utf8(identity[key], limit);
    w.u16(b.length).bytes(b);
  }
  return w.take();
}

function decodePosition(body, isAircraft) {
  const r = new ByteReader(body, 12); // ObjectId and NetTime are not authoritative
  const p = { lat: r.f64() * RAD2DEG, lon: r.f64() * RAD2DEG, alt: r.f64() };
  p.pitch = r.f32() * RAD2DEG;
  p.bank = r.f32() * RAD2DEG;
  p.heading = ((r.f32() * RAD2DEG) % 360 + 360) % 360;
  p.vX = r.f32(); p.vY = r.f32(); p.vZ = r.f32();
  p.kin = [r.f32(), r.f32(), r.f32(), r.f32(), r.f32(), r.f32()];
  if (isAircraft) {
    p.ctl = [r.i16(), r.i16(), r.i16(), r.i16(), r.i16()];
    p.elevation = r.f32();
    p.staticCgToGround = r.f32();
  } else {
    p.ctl = null;
    p.elevation = r.f32(); // `Height` for objects
    p.staticCgToGround = NaN;
  }
  p.groundFlags = r.u8();
  return p;
}

function encodePosition(f, i, trackId, time, isAircraft) {
  const w = new ByteWriter(103);
  w.u32(trackId).f64(time / 1e6);
  w.f64(f.lat[i] * DEG2RAD).f64(f.lon[i] * DEG2RAD).f64(f.alt[i]);
  w.f32(f.pitch[i] * DEG2RAD).f32(f.bank[i] * DEG2RAD).f32(f.heading[i] * DEG2RAD);
  w.f32(f.vX[i]).f32(f.vY[i]).f32(f.vZ[i]);
  for (let k = 0; k < 6; k++) w.f32(f.kin ? f.kin[i * 6 + k] : 0);
  if (isAircraft) {
    for (let k = 0; k < 5; k++) w.i16(f.ctl ? f.ctl[i * 5 + k] : 0);
    w.f32(f.elevation[i] || 0).f32(f.staticCgToGround ? f.staticCgToGround[i] : NaN);
  } else {
    w.f32(f.elevation[i] || 0);
  }
  w.u8(f.groundFlags[i]);
  return w.take();
}

/** A `variables` body as `[{ kind, id, value }]`; string values in the model's form (length-prefixed bytes). */
function decodeVariables(body) {
  const r = new ByteReader(body, 4);
  const count = r.u8();
  const entries = [];
  for (let i = 0; i < count; i++) {
    const id = r.u32(), kind = r.u8();
    if (kind === VALUE.INT32) entries.push({ kind, id, value: r.i32() });
    else if (kind === VALUE.FLOAT32) entries.push({ kind, id, value: r.f32() });
    else if (kind === VALUE.STRING) {
      const text = r.bytes(r.u16());
      entries.push({ kind, id, value: new ByteWriter().varint(text.length).bytes(text).take() });
    } else throw new Jfs2Error(`Unknown variable kind ${kind}.`, 'badRecord');
  }
  return entries;
}

function encodeVariables(entries, trackId) {
  const w = new ByteWriter();
  w.u32(trackId).u8(entries.length);
  for (const e of entries) {
    w.u32(e.id).u8(e.kind);
    if (e.kind === VALUE.INT32) w.i32(e.value);
    else if (e.kind === VALUE.FLOAT32) w.f32(e.value);
    else {
      const r = new ByteReader(e.value);
      const text = utf8(decoder.decode(r.bytes(r.varint())), STRING_LIMIT);
      w.u16(text.length).bytes(text);
    }
  }
  return w.take();
}

// ---- decode -----------------------------------------------------------------

function columns(rows) {
  const n = rows.length;
  const f = {
    times: new Float64Array(n), types: new Uint8Array(n),
    lat: new Float64Array(n), lon: new Float64Array(n), alt: new Float64Array(n),
    pitch: new Float32Array(n), bank: new Float32Array(n), heading: new Float32Array(n),
    vX: new Float32Array(n), vY: new Float32Array(n), vZ: new Float32Array(n),
    kin: new Float32Array(n * 6), ctl: new Int16Array(n * 5),
    elevation: new Float32Array(n), staticCgToGround: new Float32Array(n), groundFlags: new Uint8Array(n),
    opaquePayload: new Array(n).fill(null),
  };
  rows.forEach((row, i) => {
    f.times[i] = row.time;
    f.types[i] = row.type;
    const p = row.position;
    if (!p) { f.opaquePayload[i] = row.payload; return; }
    for (const key of ['lat', 'lon', 'alt', 'pitch', 'bank', 'heading', 'vX', 'vY', 'vZ', 'elevation', 'staticCgToGround', 'groundFlags']) f[key][i] = p[key];
    f.kin.set(p.kin, i * 6);
    if (p.ctl) f.ctl.set(p.ctl, i * 5);
  });
  return f;
}

function parseVariableNames(bytes) {
  const names = new Map();
  if (!bytes) return names;
  for (const line of decoder.decode(bytes).split('\n')) {
    const tab = line.indexOf('\t');
    if (tab > 0) names.set(parseInt(line.slice(0, tab), 16) >>> 0, line.slice(tab + 1));
  }
  return names;
}

function decodeTrackOpen(body) {
  const r = new ByteReader(body);
  return { ownerKind: r.u8(), nickname: r.string(), sourceApp: r.string(), simulator: r.string() };
}

const sameBytes = (a, b, from) => a.length === b.length && a.every((v, i) => i < from || v === b[i]);

/**
 * Decodes a `.jfs2` ArrayBuffer into `{ tracks, warnings, info }`. Damaged parts are skipped and named in `warnings`
 * (spec §8.2): after a lost chunk nothing is applied until the next keyframe, whose snapshot restores the state.
 */
export async function decodeJfs2File(arrayBuffer, { sourceFileName = '' } = {}) {
  const file = await readContainer(new Uint8Array(arrayBuffer));
  const warnings = [];
  if (!file.finished) warnings.push('The recording was not finished (the program stopped while recording); it is read as far as it was written.');

  const building = new Map(); // track id -> state, in order of appearance
  const skipped = new Map();
  let damagedRecords = 0;
  let lost = false;
  const unreliable = new Set();

  const addRow = (t, row) => { t.rows.push(row); t.last = Math.max(t.last, row.time); };

  for (const chunk of file.chunks) {
    lost = lost || chunk.precededByGap;
    if (lost && !chunk.keyframe) continue;
    // a linear read has seen what a snapshot summarises: it is used only after a loss, or to heal a damaged track
    const restore = lost;
    lost = false;
    const heal = new Set();
    for (const r of chunk.records) {
      if (!r.snapshot) break;
      const t = building.get(r.track);
      if (!t || !t.identity || unreliable.has(r.track)) heal.add(r.track);
      unreliable.delete(r.track);
    }

    for (const record of chunk.records) {
      if (record.snapshot && !restore && !heal.has(record.track)) continue;
      const kind = file.kinds.get(record.kind);
      if (kind.version !== 1 || !(kind.name in KIND)) {
        const key = `${kind.name} v${kind.version}`;
        skipped.set(key, (skipped.get(key) || 0) + 1);
        continue;
      }
      let t = building.get(record.track);
      const seconds = record.time / 1e6;
      try {
        if (kind.name === 'track-open') {
          if (!t) building.set(record.track, { open: decodeTrackOpen(record.body), identity: null, latest: null, rows: [], last: -Infinity, positions: 0 });
          continue;
        }
        if (!t) continue;
        // a snapshot's records keep the time of what they summarise, which may lie before rows already read
        const time = record.snapshot ? Math.max(seconds, t.last) : seconds;
        if (kind.name === 'identity') {
          const identity = decodeIdentity(record.body);
          if (!t.identity) t.identity = identity;
          else if (!sameBytes(record.body, t.latest, 4)) addRow(t, { time, type: FRAME_TYPE.IDENTITY, payload: record.body.slice() });
          t.latest = record.body.slice();
        } else if (kind.name === 'position' || kind.name === 'object-position') {
          if (record.snapshot && seconds <= t.last) continue;
          const aircraft = kind.name === 'position';
          addRow(t, { time, type: aircraft ? FRAME_TYPE.AIRCRAFT_POSITION : FRAME_TYPE.OBJECT_POSITION, position: decodePosition(record.body, aircraft) });
          t.positions++;
        } else if (kind.name === 'variables') {
          const entries = decodeVariables(record.body);
          for (const value of [VALUE.INT32, VALUE.FLOAT32, VALUE.STRING]) {
            const mine = entries.filter((e) => e.kind === value);
            if (mine.length) addRow(t, { time, type: ROW_OF_VALUE[value], payload: buildVariableFrame(ROW_OF_VALUE[value], mine) });
          }
        } else if (kind.name === 'event') {
          if (record.body.length < 12) throw new Jfs2Error('Short event record.', 'badRecord');
          addRow(t, { time, type: FRAME_TYPE.SIM_EVENT, payload: record.body.slice(4, 12) });
        }
      } catch (err) {
        if (!(err instanceof Jfs2Error)) throw err;
        damagedRecords++;
        unreliable.add(record.track);
      }
    }
    if (!chunk.complete) lost = true;
  }

  for (const message of file.damage) warnings.push(`Damaged recording: ${message}.`);
  if (damagedRecords) warnings.push(`${damagedRecords} record(s) could not be read and were skipped.`);
  for (const [key, count] of skipped) warnings.push(`${count} "${key}" record(s) were skipped: this toolkit does not know them, and saving will not keep them.`);

  const variableNames = parseVariableNames(file.attachments.get(VARIABLE_NAMES_FILE));
  const tracks = [];
  for (const t of building.values()) {
    if (!t.identity || !t.positions) continue;
    const id = t.identity;
    const frames = columns(t.rows);
    tracks.push({
      id: `t${tracks.length}_${Math.random().toString(36).slice(2, 10)}`,
      sourceFileName,
      plane: id.isPlane, isAircraft: id.isAircraft, callsign: id.callsign, nickname: t.open.nickname, model: id.model,
      typeRole: id.typeRole, icaoType: id.icaoType, icaoAirline: id.icaoAirline, livery: id.livery,
      timeOffsetS: 0, visible: true, showAltitude: true, showSpeed: true, showEvents: true,
      frames,
      events: deriveEvents(frames),
      // what the file says beyond the model, kept for saving
      jfs2: {
        identity: id, ownerKind: t.open.ownerKind, sourceApp: t.open.sourceApp, simulator: t.open.simulator,
        startUtc: file.header.startUtc, metadata: file.header.metadata, variableNames,
      },
    });
  }
  if (!tracks.length) throw new Jfs2Error(`This recording holds nothing that can be shown. ${warnings.join(' ')}`.trim(), 'empty');
  return { tracks, warnings, info: { startUtc: file.header.startUtc, metadata: file.header.metadata } };
}

// ---- encode -----------------------------------------------------------------

const isPosition = (type) => type === FRAME_TYPE.AIRCRAFT_POSITION || type === FRAME_TYPE.OBJECT_POSITION;

/** The identity a track opens with: what the file said, overridden by the track's own (editable) fields. */
function openingIdentity(track) {
  const identity = { classConfirmed: false, ...(track.jfs2 && track.jfs2.identity) };
  identity.isAircraft = track.isAircraft !== false;
  identity.isPlane = identity.isAircraft && track.plane !== false;
  identity.typeRole = track.typeRole || 0;
  for (const key of TRACK_IDENTITY_FIELDS) identity[key] = track[key] || '';
  return identity;
}

/** A mid-track identity change, with the fields the user edited on the track applied to it as well. */
function laterIdentity(track, body) {
  const identity = decodeIdentity(body);
  const original = track.jfs2 && track.jfs2.identity;
  if (!original) return identity;
  for (const key of TRACK_IDENTITY_FIELDS) {
    if ((track[key] || '') !== (original[key] || '')) identity[key] = track[key] || '';
  }
  return identity;
}

function metadataFor(tracks) {
  const metadata = new Map([['app', APP_NAME]]);
  const simulators = new Set(tracks.map((t) => (t.jfs2 && t.jfs2.simulator) || ''));
  if (simulators.size === 1 && [...simulators][0]) metadata.set('sim', [...simulators][0]);
  for (const t of tracks) {
    for (const [key, value] of (t.jfs2 && t.jfs2.metadata) || []) {
      // `base` is private to JoinFS's working files
      if (!metadata.has(key) && key !== 'sim' && key !== 'base') metadata.set(key, value);
    }
  }
  return [...metadata];
}

/** StartUtc of the output: when its time 0 happened, taken from the first track that knows. */
export function startUtcFor(tracks, rebaseS) {
  const known = tracks.find((t) => t.jfs2 && t.jfs2.startUtc);
  if (!known) return Date.now() * 1000;
  return known.jfs2.startUtc - Math.round(((known.timeOffsetS || 0) + rebaseS) * 1e6);
}

/**
 * Encodes tracks (frame times already final) as a finished `.jfs2` file.
 * `rebaseS` is the shift the export applied after the track offsets, so StartUtc stays right.
 * Follows JoinFS's writer: ~2 s chunks, every fifth a keyframe with a snapshot, variables written as changes.
 */
export async function encodeJfs2File(tracks, { rebaseS = 0, startUtc, compress = true } = {}) {
  const writable = tracks.filter((t) => t.frames.types.some(isPosition));
  if (!writable.length) throw new Error('No track with a position to save.');

  const writer = new ContainerWriter({ startUtc: startUtc ?? startUtcFor(writable, rebaseS), metadata: metadataFor(writable) });
  for (const [name, id] of Object.entries(KIND)) writer.schema(id, name, 1);

  // all rows of all tracks in one time order; equal times keep track order, then row order
  const order = [];
  writable.forEach((track, t) => {
    for (let i = 0; i < track.frames.times.length; i++) order.push({ time: Math.max(0, Math.round(track.frames.times[i] * 1e6)), t, i });
  });
  order.sort((a, b) => a.time - b.time || a.t - b.t || a.i - b.i);
  const rowsLeft = writable.map((track) => track.frames.times.length);

  const open = new Map(); // track index -> state for snapshots, in opening order
  const index = [];
  const vuids = new Set();
  let chunk = null;
  let chunkCount = 0;

  const startChunk = (time) => {
    const keyframe = chunkCount % CHUNKS_PER_KEYFRAME === 0;
    const snapshot = [];
    if (keyframe) {
      for (const s of open.values()) {
        snapshot.push(s.open, s.identity);
        if (s.position) snapshot.push(s.position);
        const entries = [...s.variables.values()];
        for (let k = 0; k < entries.length; k += MAX_ENTRIES) {
          snapshot.push({ kind: KIND.variables, track: s.id, time: s.variablesTime, body: encodeVariables(entries.slice(k, k + MAX_ENTRIES), s.id) });
        }
      }
    }
    chunk = { tMin: time, tMax: time, keyframe, snapshot, records: [], compress };
  };
  const endChunk = async () => {
    if (!chunk) return;
    await writer.chunk(chunk);
    chunk = null;
    chunkCount++;
  };

  for (const { time, t, i } of order) {
    const track = writable[t];
    const f = track.frames;
    const id = t + 1;
    if (!chunk) startChunk(time);
    chunk.tMax = time;
    const add = (kind, body) => {
      const record = { kind: KIND[kind], track: id, time, body };
      chunk.records.push(record);
      return record;
    };

    let state = open.get(t);
    if (!state) {
      const identity = openingIdentity(track);
      const meta = track.jfs2 || {};
      const body = new ByteWriter().u8(meta.ownerKind || 0).string(track.nickname).string(meta.sourceApp || APP_NAME).string(meta.simulator).take();
      state = {
        id, open: add('track-open', body), identity: add('identity', encodeIdentity(identity, id)),
        position: null, variables: new Map(), variablesTime: time,
      };
      open.set(t, state);
      index[t] = { id, first: time, last: time, callsign: identity.callsign, model: identity.model };
    }

    const type = f.types[i];
    if (isPosition(type)) {
      const aircraft = type === FRAME_TYPE.AIRCRAFT_POSITION;
      state.position = add(aircraft ? 'position' : 'object-position', encodePosition(f, i, id, time, aircraft));
    } else if (type === FRAME_TYPE.SIM_EVENT) {
      add('event', new ByteWriter(12).u32(id).bytes(f.opaquePayload[i]).take());
    } else if (type === FRAME_TYPE.IDENTITY) {
      const identity = laterIdentity(track, f.opaquePayload[i]);
      const body = encodeIdentity(identity, id);
      if (!sameBytes(body, state.identity.body, 0)) {
        state.identity = add('identity', body);
        Object.assign(index[t], { callsign: identity.callsign, model: identity.model });
      }
    } else {
      const kind = ROW_OF_VALUE.indexOf(type);
      const changes = [];
      for (const e of parseVariableFrame(type, f.opaquePayload[i])) {
        const key = `${kind}:${e.id}`;
        const old = state.variables.get(key);
        const same = old && (kind === VALUE.STRING ? sameBytes(old.value, e.value, 0) : Object.is(old.value, e.value));
        if (same) continue;
        const entry = { kind, id: e.id, value: e.value };
        state.variables.set(key, entry);
        vuids.add(e.id);
        changes.push(entry);
      }
      for (let k = 0; k < changes.length; k += MAX_ENTRIES) add('variables', encodeVariables(changes.slice(k, k + MAX_ENTRIES), id));
      if (changes.length) state.variablesTime = time;
    }

    index[t].last = time;
    if (--rowsLeft[t] === 0) {
      add('track-close', new Uint8Array(0));
      open.delete(t);
    }
    if (chunk.tMax - chunk.tMin >= CHUNK_SPAN_US) await endChunk();
  }
  await endChunk();

  const names = new Map(VARIABLE_NAMES);
  for (const track of writable) for (const [vuid, name] of (track.jfs2 && track.jfs2.variableNames) || []) names.set(vuid, name);
  const lines = [...vuids].sort((a, b) => a - b).filter((v) => names.has(v)).map((v) => `${v.toString(16).padStart(8, '0')}\t${names.get(v)}\n`);
  if (lines.length) writer.attach(VARIABLE_NAMES_FILE, 'text/plain; charset=utf-8', encoder.encode(lines.join('')));

  return writer.finish(index);
}
