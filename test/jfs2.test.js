import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ByteWriter, ContainerWriter, readContainer, crc32 } from '../src/jfs2-container.js';
import { decodeJfs2File, encodeJfs2File, encodeIdentity, decodeIdentity } from '../src/jfs2-codec.js';
import { decodeJfsFile } from '../src/jfs-codec.js';
import { FRAME_TYPE } from '../src/frame-types.js';
import { buildVariableFrame, clipTrack, parseVariableFrame } from '../src/track-clip.js';
import { VU } from '../src/variables.js';
import { formats } from '../src/formats/index.js';
import { buildSyntheticTrack } from './helpers/jfs-samples.js';

/** JoinFS's own golden file (JoinFS/docs/recording/jfs2/tools/example.jfs2, spec appendix A). */
const example = new Uint8Array(readFileSync(new URL('./fixtures/example.jfs2', import.meta.url)));
const ab = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
const decode = (u8) => decodeJfs2File(ab(u8));
const positions = (track) => [...track.frames.types].flatMap((type, i) => (type === 1 || type === 0 ? [i] : []));
const near = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);

/** A track of `seconds` at 10 Hz with the given extra rows `{ time, type, payload }` merged in by time. */
function makeTrack(seconds = 25, extra = [], props = {}) {
  const base = buildSyntheticTrack({ frameCount: seconds * 10, withLivery: true });
  const rows = [...Array(seconds * 10).keys()].map((i) => ({ time: i / 10, src: i })).concat(extra).sort((a, b) => a.time - b.time);
  const n = rows.length;
  const frames = {};
  for (const [key, col] of Object.entries(base.frames)) frames[key] = Array.isArray(col) ? new Array(n).fill(null) : new col.constructor(n);
  rows.forEach((row, i) => {
    if (row.src !== undefined) for (const [key, col] of Object.entries(base.frames)) frames[key][i] = col[row.src];
    else { frames.types[i] = row.type; frames.opaquePayload[i] = row.payload; }
    frames.times[i] = row.time;
  });
  return { ...base, frames, ...props };
}

const gear = (time, value) => ({ time, type: FRAME_TYPE.INTEGER_VARIABLES, payload: buildVariableFrame(11, [{ id: VU.gear, value }]) });

test('crc32 matches the check value of the specification', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('the container writer reproduces the golden example file byte for byte', async () => {
  const w = new ContainerWriter({ startUtc: 1_790_000_000_000_000, metadata: [['app', 'JoinFS']] });
  w.schema(1, 'track-open', 1);
  w.schema(2, 'track-close', 1);
  const open = new ByteWriter().u8(0).string('A').string('').string('').take();
  await w.chunk({
    tMin: 0, tMax: 1_000_000, keyframe: true,
    records: [{ kind: 1, track: 1, time: 0, body: open }, { kind: 2, track: 1, time: 1_000_000, body: new Uint8Array(0) }],
  });
  assert.deepEqual(w.finish([{ id: 1, first: 0, last: 1_000_000, callsign: '', model: '' }]), example);
});

test('the container reader reads the golden example file', async () => {
  const file = await readContainer(example);
  assert.equal(file.finished, true);
  assert.deepEqual(file.damage, []);
  assert.deepEqual(file.header, { startUtc: 1_790_000_000_000_000, metadata: [['app', 'JoinFS']] });
  assert.deepEqual(file.chunks[0].records.map((r) => [r.kind, r.track, r.time]), [[1, 1, 0], [2, 1, 1_000_000]]);
});

test('round trip: positions, identity, variables, events and header data survive, with compressed chunks', async () => {
  const track = makeTrack(25, [
    gear(0, 1), gear(5, 1), gear(12, 0),
    { time: 0, type: FRAME_TYPE.STRING8_VARIABLES, payload: buildVariableFrame(13, [{ id: 77, value: Uint8Array.of(3, 65, 66, 67) }]) },
    { time: 3, type: FRAME_TYPE.SIM_EVENT, payload: Uint8Array.of(1, 0, 0, 0, 2, 0, 0, 0) },
  ]);
  const bytes = await encodeJfs2File([track], { startUtc: 1_700_000_000_000_000 });
  assert.ok((await encodeJfs2File([track], { startUtc: 0, compress: false })).length > bytes.length, 'chunks are deflated');
  const { tracks, warnings } = await decode(bytes);
  assert.deepEqual(warnings, []);
  const [out] = tracks;
  for (const key of ['callsign', 'nickname', 'model', 'livery', 'icaoType', 'typeRole', 'plane']) assert.equal(out[key], track[key], key);
  assert.equal(out.jfs2.startUtc, 1_700_000_000_000_000);

  const a = positions(track), b = positions(out);
  assert.equal(b.length, a.length);
  for (const k of [0, 100, a.length - 1]) {
    for (const key of ['times', 'lat', 'lon', 'alt']) near(out.frames[key][b[k]], track.frames[key][a[k]], 1e-9);
    near(out.frames.heading[b[k]], track.frames.heading[a[k]]);
    assert.equal(out.frames.groundFlags[b[k]], track.frames.groundFlags[a[k]]);
    assert.equal(out.frames.staticCgToGround[b[k]], 1.5);
  }
  assert.deepEqual(out.events.map((e) => [e.timeS, e.label]), [[0, 'Gear: Down'], [12, 'Gear: Up']], 'the unchanged value at 5 s is not written');
  const event = [...out.frames.types].indexOf(FRAME_TYPE.SIM_EVENT);
  assert.deepEqual(out.frames.opaquePayload[event], Uint8Array.of(1, 0, 0, 0, 2, 0, 0, 0));
  const text = [...out.frames.types].indexOf(FRAME_TYPE.STRING8_VARIABLES);
  assert.deepEqual(parseVariableFrame(13, out.frames.opaquePayload[text])[0], { id: 77, value: Uint8Array.of(3, 65, 66, 67) });
  assert.equal(out.jfs2.variableNames.get(VU.gear), 'GEAR HANDLE POSITION');

  // a second save changes nothing in what is read back
  const again = (await decode(await encodeJfs2File(tracks))).tracks[0];
  assert.deepEqual(again.frames, out.frames);
});

test('the first chunk is a keyframe, later keyframes carry a snapshot, and tracks are closed', async () => {
  const file = await readContainer(await encodeJfs2File([makeTrack(45, [gear(0, 1)])]));
  assert.ok(file.chunks.length > 15);
  assert.equal(file.chunks[0].keyframe, true);
  assert.equal(file.chunks[0].records.filter((r) => r.snapshot).length, 0);
  const second = file.chunks.filter((c) => c.keyframe)[1];
  const names = second.records.filter((r) => r.snapshot).map((r) => file.kinds.get(r.kind).name);
  assert.deepEqual(names, ['track-open', 'identity', 'position', 'variables']);
  const last = file.chunks.at(-1).records.at(-1);
  assert.equal(file.kinds.get(last.kind).name, 'track-close');
});

test('an unfinished file is read as far as it was written', async () => {
  const bytes = await encodeJfs2File([makeTrack(30)]);
  const { tracks, warnings } = await decode(bytes.subarray(0, Math.floor(bytes.length * 0.6)));
  assert.match(warnings.join(' '), /not finished/);
  assert.ok(positions(tracks[0]).length > 100 && positions(tracks[0]).length < 300);
});

test('after a damaged chunk reading resumes at the next keyframe', async () => {
  const bytes = await encodeJfs2File([makeTrack(45, [gear(0, 1)])], { compress: false });
  const damaged = bytes.slice();
  damaged[Math.floor(bytes.length * 0.15)] ^= 0xff;
  const { tracks, warnings } = await decode(damaged);
  assert.match(warnings.join(' '), /Damaged recording/);
  const times = positions(tracks[0]).map((i) => tracks[0].frames.times[i]);
  assert.ok(times.length < 450 && times.length > 250);
  near(times.at(-1), 44.9, 1e-9);
});

test('a change of aircraft during a track survives, and an edited callsign applies to it too', async () => {
  const later = { isAircraft: true, isPlane: true, typeRole: 1, callsign: 'TEST01', model: 'Piper', icaoType: 'PA18' };
  const track = makeTrack(25, [{ time: 8, type: FRAME_TYPE.IDENTITY, payload: encodeIdentity(later, 1) }]);
  const first = (await decode(await encodeJfs2File([track]))).tracks[0];
  assert.equal(first.model, 'Cessna 172');
  const row = [...first.frames.types].indexOf(FRAME_TYPE.IDENTITY);
  assert.equal(decodeIdentity(first.frames.opaquePayload[row]).model, 'Piper');

  first.callsign = 'NEWCS';
  const edited = (await decode(await encodeJfs2File([first]))).tracks[0];
  const changed = decodeIdentity(edited.frames.opaquePayload[[...edited.frames.types].indexOf(FRAME_TYPE.IDENTITY)]);
  assert.deepEqual([edited.callsign, changed.callsign, changed.model], ['NEWCS', 'NEWCS', 'Piper']);

  // trimming past the change keeps it
  const clipped = clipTrack(first, 15, Infinity);
  assert.equal(clipped.frames.types[0], FRAME_TYPE.IDENTITY);
  assert.equal(decodeIdentity(clipped.frames.opaquePayload[0]).model, 'Piper');
});

test('a boat or vehicle stays a non-aircraft object', async () => {
  const boat = makeTrack(5, [], { isAircraft: false, plane: false, callsign: '', model: 'Ship' });
  boat.frames.types.fill(FRAME_TYPE.OBJECT_POSITION);
  const [out] = (await decode(await encodeJfs2File([boat]))).tracks;
  assert.equal(out.isAircraft, false);
  assert.ok([...out.frames.types].every((t) => t === FRAME_TYPE.OBJECT_POSITION));
  near(out.frames.elevation[0], 300);
});

test('long strings are cut to the codec limits', async () => {
  const [out] = (await decode(await encodeJfs2File([makeTrack(2, [], { icaoType: 'ATCCOM.AC_MODEL', callsign: 'ä'.repeat(40) })]))).tracks;
  assert.equal(out.icaoType, 'ATCCOM.A');
  assert.equal(out.callsign, 'ä'.repeat(16));
});

test('merged tracks share one timeline and StartUtc follows the export rebase', async () => {
  const a = makeTrack(10, [], { callsign: 'A' });
  a.jfs2 = { startUtc: 1_000_000_000, metadata: [['title', 'Tour']], identity: {} };
  const b = makeTrack(10, [], { callsign: 'B' });
  const bytes = await encodeJfs2File([a, b], { rebaseS: 2 });
  const file = await readContainer(bytes);
  assert.equal(file.header.startUtc, 1_000_000_000 - 2_000_000);
  assert.equal(new Map(file.header.metadata).get('title'), 'Tour');
  assert.equal(new Map(file.header.metadata).get('app'), 'JoinFS Recording Toolkit');
  assert.deepEqual((await decode(bytes)).tracks.map((t) => t.callsign), ['A', 'B']);
});

test('an old .jfs recording is saved as .jfs2', async () => {
  const old = new Uint8Array(readFileSync(new URL('./fixtures/legacy-staticcg-other.jfs', import.meta.url)));
  const { tracks } = decodeJfsFile(ab(old));
  const [out] = (await decode(await formats.encode('jfs2', tracks))).tracks;
  assert.equal(out.callsign, tracks[0].callsign);
  assert.equal(positions(out).length, 12);
  assert.equal(out.frames.staticCgToGround[0], 1.5);
  assert.deepEqual(Array.from(out.frames.ctl), Array.from(tracks[0].frames.ctl));
  assert.deepEqual(Array.from(out.frames.kin), Array.from(tracks[0].frames.kin));
});

test('the registry recognises .jfs2 by content and cannot write .jfs any more', async () => {
  assert.equal(formats.detect(example, 'whatever.bin').id, 'jfs2');
  assert.deepEqual(formats.exportable().map((f) => f.id), ['jfs2', 'kml']);
  assert.throws(() => formats.encode('jfs-legacy', []), /Cannot save/);
});
