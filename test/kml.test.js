import test from 'node:test';
import assert from 'node:assert/strict';
import { formats } from '../src/formats/index.js';
import { exportProject } from '../src/project-model.js';
import { FRAME_TYPE } from '../src/frame-types.js';
import { buildSyntheticTrack } from './helpers/jfs-samples.js';

const text = (bytes) => new TextDecoder().decode(bytes);
const count = (s, needle) => s.split(needle).length - 1;
const START = Date.UTC(2026, 5, 1, 10, 0, 0) * 1000; // µs

function flight(options = {}) {
  const track = buildSyntheticTrack({ frameCount: 200, ...options }); // 10 s at 20 positions a second
  track.jfs2 = { startUtc: START };
  return track;
}

const exportKml = async (tracks, options) => text(await exportProject({ tracks }, { formatId: 'kml', ...options }));

test('the Earth variant writes a timed gx:Track with about one point a second', async () => {
  const kml = await exportKml([flight()]);
  assert.match(kml, /<name>TEST01 \(Test Pilot\)<\/name>/);
  assert.match(kml, /<when>2026-06-01T10:00:00\.000Z<\/when>/);
  assert.match(kml, /<gx:coord>9\.450000 48\.900000 300\.0<\/gx:coord>/);
  assert.match(kml, /<altitudeMode>absolute<\/altitudeMode>/);
  const points = count(kml, '<when>');
  assert.ok(points >= 10 && points <= 12, `${points} points`);
  assert.equal(count(kml, '<gx:coord>'), points);
  assert.equal(count(kml, '<gx:value>'), points);
  // the last position is kept
  assert.match(kml, /<when>2026-06-01T10:00:09\.950Z<\/when>/);
  assert.match(kml, /<color>ffa7794e<\/color>/); // #4e79a7 as aabbggrr
});

test('time stamps stay true when a track is moved on the timeline', async () => {
  const first = flight({ id: 'a' });
  const later = flight({ id: 'b', callsign: 'TEST02' });
  later.timeOffsetS = 60;
  const kml = await exportKml([first, later]);
  const [, a, b] = kml.split('<Placemark>');
  assert.match(a, /<gx:Track>[^\n]*\n<when>2026-06-01T10:00:00\.000Z/);
  assert.match(b, /<gx:Track>[^\n]*\n<when>2026-06-01T10:01:00\.000Z/);
});

test('the My Maps variant writes simplified lines without time elements', async () => {
  const kml = await exportKml([flight()], { variant: 'maps' });
  assert.doesNotMatch(kml, /<when>|gx:Track|<Schema/);
  const line = /<coordinates>\n([\s\S]*?)\n<\/coordinates>/.exec(kml)[1].split('\n');
  assert.equal(line.length, 2); // the synthetic flight is a straight line
  assert.equal(line[0], '9.450000,48.900000,300.0');
});

test('a parked aircraft is clamped to the ground, and a marker in My Maps', async () => {
  const parked = flight();
  parked.frames.lat.fill(48.236);
  parked.frames.lon.fill(11.555);
  parked.frames.groundFlags.fill(1);
  assert.match(await exportKml([parked]), /<gx:Track><altitudeMode>clampToGround<\/altitudeMode>/);
  assert.match(await exportKml([parked], { variant: 'maps' }), /<Point><altitudeMode>clampToGround<\/altitudeMode>/);
});

test('rows that are not positions are ignored, and names cannot break the XML', async () => {
  const track = flight({ callsign: 'A&B <1>\u0001' });
  track.nickname = '<img src=x>';
  track.frames.types[5] = FRAME_TYPE.FLOAT_VARIABLES;
  track.frames.lat[5] = 0;
  track.frames.lon[5] = 0;
  const kml = await exportKml([track]);
  assert.match(kml, /<name>A&amp;B &lt;1&gt; \(&lt;img src=x&gt;\)<\/name>/);
  assert.match(kml, /Pilot: img src=x/);
  assert.doesNotMatch(kml, /\u0001|<gx:coord>0\.000000/);
});

test('translated labels are used, and KML cannot be imported', async () => {
  const kml = await exportKml([flight()], { labels: { pilot: 'Flugzeugführer' } });
  assert.match(kml, /Flugzeugführer: Test Pilot/);
  assert.match(kml, /Recorded \(UTC\): 2026-06-01 10:00:00/);
  assert.ok(!formats.importExtensions().includes('.kml'));
});

test('a large project stays below the My Maps size limit', async () => {
  const tracks = Array.from({ length: 60 }, (_, k) => {
    const track = flight({ id: `t${k}`, callsign: `T${k}`, frameCount: 4000 });
    for (let i = 0; i < 4000; i++) track.frames.lat[i] = 48 + (i % 2) * 0.01 + i * 1e-6; // nothing to simplify away
    return track;
  });
  const bytes = await exportProject({ tracks }, { formatId: 'kml', variant: 'maps' });
  assert.ok(bytes.length < 5 * 1024 * 1024, `${bytes.length} bytes`);
});
