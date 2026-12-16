import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { decodeJfsFile } from '../src/jfs-codec.js';
import { decodeJfs2File, encodeJfs2File } from '../src/jfs2-codec.js';
import { FIXTURES, buildFixture } from './helpers/fixture-builders.js';

const read = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const ab = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

for (const [name, o] of Object.entries(FIXTURES)) {
  test(`golden fixture ${name}: encoder output is byte-identical and the reader reports ${o.layout}`, () => {
    const golden = read(name);
    assert.equal(Buffer.compare(Buffer.from(golden), Buffer.from(buildFixture(o))), 0, 'encoder drifted from the golden bytes');
    const r = decodeJfsFile(ab(golden), { sourceFileName: name });
    assert.equal(r.layout, o.layout);
    assert.equal(r.tracks[0].frames.times.length, 12);
  });
}

test('the two layouts differ by exactly 4 bytes per position frame', () => {
  const d = read('current-other.jfs').length - read('legacy-staticcg-other.jfs').length;
  assert.equal(d, -12 * 4);
});

test('converter output (vendored) is a .jfs2 file that the toolkit decodes and saves unchanged', async () => {
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(new URL('../src/vendor/joinfs-gpx-to-jfs.js', import.meta.url), 'utf8'),
    { module, console, URL, setTimeout, TextEncoder, TextDecoder });
  const pts = Array.from({ length: 600 }, (_, i) => ({ t: 1.78e9 + i, lat: 50 + i * 2e-4, lon: 10 + i * 3e-4, ele: 400 + (i < 100 || i > 500 ? 0 : 300) }));
  const { data } = module.exports._core.convertPoints(pts, 'FIXTURE', { callsign: 'D-EGPX', livery: 'Blue' });
  const first = await decodeJfs2File(ab(data));
  assert.deepEqual(first.warnings, []);
  assert.deepEqual([first.tracks[0].callsign, first.tracks[0].livery], ['D-EGPX', 'Blue']);
  assert.equal(first.info.startUtc, 1.78e15, 'StartUtc is the time of the first GPX point');
  assert.ok(first.tracks[0].frames.times.length > 100);
  assert.ok(first.tracks[0].events.some((e) => e.variable === 'gear'), 'gear/flaps/lights come through');

  const again = await decodeJfs2File(ab(await encodeJfs2File(first.tracks)));
  const a = first.tracks[0].frames, b = again.tracks[0].frames;
  const positions = (f) => Array.from(f.types).flatMap((t, i) => (t === 1 ? [i] : []));
  const ia = positions(a), ib = positions(b);
  assert.equal(ib.length, ia.length);
  for (const k of ['times', 'lat', 'lon', 'alt', 'heading', 'groundFlags']) {
    ia.forEach((v, n) => assert.ok(Math.abs(a[k][v] - b[k][ib[n]]) < 1e-4, k));
  }
  assert.deepEqual(again.tracks[0].events, first.tracks[0].events);
});
