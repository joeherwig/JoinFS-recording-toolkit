// Writer for the old `.jfs` layouts. The app no longer writes them; the tests use this to make input for the reader
// (and for the golden fixtures in test/fixtures/).
import { LAYOUT } from '../../src/jfs-codec.js';
import { FRAME_TYPE } from '../../src/frame-types.js';

const DEG2RAD = Math.PI / 180;
export const TARGET_VERSION = 21008;
const POSITION_PAYLOAD_SIZE = { [LAYOUT.CURRENT]: 87, [LAYOUT.LEGACY_STATIC_CG]: 91 }; // after the 9-byte frame header

function netStringBytes(s) {
  const utf8 = new TextEncoder().encode(s || '');
  let n = utf8.length;
  const prefix = [];
  for (;;) {
    const byte = n & 0x7f;
    n >>>= 7;
    if (n) prefix.push(byte | 0x80); else { prefix.push(byte); break; }
  }
  const out = new Uint8Array(prefix.length + utf8.length);
  out.set(prefix, 0);
  out.set(utf8, prefix.length);
  return out;
}

function encodeAircraftPositionFrame(dv, u8, pos, f, withStaticCg) {
  dv.setFloat64(pos, f.lat * DEG2RAD, true); pos += 8;
  dv.setFloat64(pos, f.lon * DEG2RAD, true); pos += 8;
  dv.setFloat64(pos, f.alt, true); pos += 8;
  dv.setFloat32(pos, f.pitch * DEG2RAD, true); pos += 4;
  dv.setFloat32(pos, f.bank * DEG2RAD, true); pos += 4;
  dv.setFloat32(pos, f.heading * DEG2RAD, true); pos += 4;
  dv.setFloat32(pos, f.vX, true); pos += 4;
  dv.setFloat32(pos, f.vY, true); pos += 4;
  dv.setFloat32(pos, f.vZ, true); pos += 4;
  for (let i = 0; i < 6; i++) { dv.setFloat32(pos, f.kin ? f.kin[i] : 0, true); pos += 4; } // angular velocity + acceleration
  for (let i = 0; i < 5; i++) { dv.setInt16(pos, f.ctl ? f.ctl[i] : 0, true); pos += 2; } // rudder, elevator, aileron, brakeL, brakeR
  dv.setFloat32(pos, f.elevation || 0, true); pos += 4;
  dv.setUint8(pos, f.groundFlags & 0xff); pos += 1; // bit 0 on ground, bit 1 sender had elevation correction
  // The current JoinFS layout has no staticCgToGround field; only the legacy-staticcg layout (kept for
  // tests and for talking to 26.6-beta builds) appends it. NaN if unknown, same convention as the network message.
  if (withStaticCg) { dv.setFloat32(pos, f.staticCgToGround, true); pos += 4; }
  return pos;
}

// ---- encode -----------------------------------------------------------------

/**
 * Encodes an array of Tracks (PLAN.md Step 2 shape, with frame `time` already final/rebased by
 * project-model.js) into a single `.jfs` file.
 * `buildVariant`: 'fs2024' writes the 3-string tail (livery+icaoType+icaoAirline); 'other' writes
 * the 2-string tail (icaoType+icaoAirline only - no livery field at all, matching non-FS2024
 * builds exactly). Always targets TARGET_VERSION (21008). `layout` defaults to the current JoinFS
 * position-frame layout (no staticCgToGround); 'legacy-staticcg' exists for tests and 26.6-beta.
 */
export function encodeJfsFile(tracks, { buildVariant = 'fs2024', layout = LAYOUT.CURRENT } = {}) {
  const fs2024 = buildVariant === 'fs2024';
  const withStaticCg = layout === LAYOUT.LEGACY_STATIC_CG;
  const positionPayload = POSITION_PAYLOAD_SIZE[layout];
  if (!positionPayload) throw new Error(`Unknown layout "${layout}".`);
  const version = TARGET_VERSION;

  // First pass: compute size.
  let size = 2 + 4; // version + aircraftCount
  const headBytesPerTrack = [];
  const tailBytesPerTrack = [];
  for (const track of tracks) {
    const head = [netStringBytes(track.callsign || ''), netStringBytes(track.nickname || ''), netStringBytes(track.model || '')];
    headBytesPerTrack.push(head);
    const tail = fs2024
      ? [netStringBytes(track.livery || ''), netStringBytes(track.icaoType || ''), netStringBytes(track.icaoAirline || '')]
      : [netStringBytes(track.icaoType || ''), netStringBytes(track.icaoAirline || '')];
    tailBytesPerTrack.push(tail);
    const headLen = head.reduce((s, b) => s + b.length, 0);
    const tailLen = tail.reduce((s, b) => s + b.length, 0);
    const frameCount = track.frames.times.length;
    let frameBytes = 0;
    for (let i = 0; i < frameCount; i++) {
      const type = track.frames.types[i];
      frameBytes += 9 + ((type === FRAME_TYPE.AIRCRAFT_POSITION || type === FRAME_TYPE.OBJECT_POSITION)
        ? positionPayload
        : track.frames.opaquePayload[i].length);
    }
    size += 1 + headLen + 1 + 4 + frameBytes + tailLen; // plane + head + typerole + frameCount + frames + tail
  }
  size += 4; // objectCount = 0

  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let p = 0;
  dv.setInt16(p, version, true); p += 2;
  dv.setInt32(p, tracks.length, true); p += 4;

  tracks.forEach((track, idx) => {
    dv.setUint8(p, track.plane === false ? 0 : 1); p += 1;
    for (const b of headBytesPerTrack[idx]) { u8.set(b, p); p += b.length; }
    dv.setUint8(p, track.typeRole || 0); p += 1;
    const frameCount = track.frames.times.length;
    dv.setInt32(p, frameCount, true); p += 4;
    for (let i = 0; i < frameCount; i++) {
      const type = track.frames.types[i];
      const t = track.frames.times[i];
      if (type === FRAME_TYPE.AIRCRAFT_POSITION || type === FRAME_TYPE.OBJECT_POSITION) {
        dv.setUint8(p, FRAME_TYPE.AIRCRAFT_POSITION); p += 1; // always upgraded to the canonical AircraftPositionFrame on write
        dv.setFloat64(p, t, true); p += 8;
        p = encodeAircraftPositionFrame(dv, u8, p, {
          lat: track.frames.lat[i], lon: track.frames.lon[i], alt: track.frames.alt[i],
          pitch: track.frames.pitch[i], bank: track.frames.bank[i], heading: track.frames.heading[i],
          vX: track.frames.vX[i], vY: track.frames.vY[i], vZ: track.frames.vZ[i],
          elevation: track.frames.elevation[i], groundFlags: track.frames.groundFlags[i],
          staticCgToGround: track.frames.staticCgToGround[i],
          kin: track.frames.kin ? track.frames.kin.subarray(i * 6, i * 6 + 6) : null,
          ctl: track.frames.ctl ? track.frames.ctl.subarray(i * 5, i * 5 + 5) : null,
        }, withStaticCg);
      } else {
        dv.setUint8(p, type); p += 1;
        dv.setFloat64(p, t, true); p += 8;
        const payload = track.frames.opaquePayload[i];
        u8.set(payload, p); p += payload.length;
      }
    }
    for (const b of tailBytesPerTrack[idx]) { u8.set(b, p); p += b.length; }
  });

  dv.setInt32(p, 0, true); p += 4; // no non-aircraft objects
  if (p !== size) throw new Error(`jfs-codec internal size mismatch: wrote ${p}, expected ${size}`);
  return u8;
}
