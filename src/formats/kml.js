// KML export for Google Earth and Google My Maps. Export only.
//
// Two variants, because the viewers read different things:
// - 'earth': Google Earth Pro (desktop). One gx:Track per recording track, with time stamps (replay) and ground speed.
//            Google Earth in the browser does not play gx:Track.
// - 'maps':  Google Earth in the browser and My Maps. Plain lines, simplified: My Maps drops time-based elements and
//            takes at most 5 MB of KML.

import { FRAME_TYPE } from '../frame-types.js';
import { isValidLatLon, horizontalSpeedKt } from '../geo.js';
import { startUtcFor } from '../jfs2-codec.js';

/** Texts written into the file; the app passes translated ones. */
export const KML_LABELS = {
  model: 'Aircraft',
  type: 'ICAO type',
  pilot: 'Pilot',
  recorded: 'Recorded (UTC)',
  duration: 'Duration',
  maxAlt: 'Highest altitude',
  speed: 'Ground speed (kt)',
};

const EARTH_STEP_S = 1;          // one point per second is plenty to look at and replay
const MAPS_POINTS_PER_TRACK = 2000;
const MAPS_POINTS_TOTAL = 100000; // about 3.5 MB of coordinates, below the 5 MB limit
const PARKED_RADIUS_M = 20;      // a track that never leaves this circle is a marker, not a line

const M_PER_DEG = 111320;

function xml(value) {
  return String(value ?? '')
    // characters XML 1.0 does not allow at all
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** '#rrggbb' to KML's aabbggrr. */
function kmlColor(hex, alpha = 'ff') {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? `${alpha}${m[3]}${m[2]}${m[1]}`.toLowerCase() : `${alpha}ffffff`;
}

/** The position rows of a track, in time order. */
function positions(track) {
  const f = track.frames;
  const out = [];
  for (let i = 0; i < f.times.length; i++) {
    const isPosition = f.types[i] === FRAME_TYPE.AIRCRAFT_POSITION || f.types[i] === FRAME_TYPE.OBJECT_POSITION;
    if (!isPosition || !isValidLatLon(f.lat[i], f.lon[i])) continue;
    if (!Number.isFinite(f.lat[i]) || !Number.isFinite(f.lon[i])) continue;
    out.push({
      t: f.times[i], lat: f.lat[i], lon: f.lon[i],
      alt: Number.isFinite(f.alt[i]) ? f.alt[i] : 0,
      speed: horizontalSpeedKt(f.vX[i] || 0, f.vZ[i] || 0),
      onGround: (f.groundFlags[i] & 1) === 1,
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

function thinByTime(points, stepS) {
  const out = [];
  let next = -Infinity;
  points.forEach((p, i) => {
    if (p.t >= next || i === points.length - 1) { out.push(p); next = p.t + stepS - 1e-6; }
  });
  return out;
}

/** Douglas-Peucker in local metres (altitude counts too), without recursion. */
function simplify(points, toleranceM) {
  if (points.length <= 2) return points;
  const scale = Math.cos((points[0].lat * Math.PI) / 180);
  const xyz = points.map((p) => [p.lon * M_PER_DEG * scale, p.lat * M_PER_DEG, p.alt]);
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const todo = [[0, points.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    const [ax, ay, az] = xyz[a];
    const dx = xyz[b][0] - ax, dy = xyz[b][1] - ay, dz = xyz[b][2] - az;
    const len2 = dx * dx + dy * dy + dz * dz;
    let worst = -1, worstD = toleranceM * toleranceM;
    for (let i = a + 1; i < b; i++) {
      const px = xyz[i][0] - ax, py = xyz[i][1] - ay, pz = xyz[i][2] - az;
      const u = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / len2)) : 0;
      const d = (px - u * dx) ** 2 + (py - u * dy) ** 2 + (pz - u * dz) ** 2;
      if (d > worstD) { worstD = d; worst = i; }
    }
    if (worst >= 0) { keep[worst] = 1; todo.push([a, worst], [worst, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

function simplifyTo(points, maxPoints) {
  let out = points;
  for (let tolerance = 3; ; tolerance *= 2) {
    out = simplify(points, tolerance);
    if (out.length <= maxPoints || tolerance > 1e5) return out;
  }
}

function isParked(points) {
  const first = points[0];
  const scale = Math.cos((first.lat * Math.PI) / 180);
  return points.every((p) => Math.hypot((p.lon - first.lon) * M_PER_DEG * scale, (p.lat - first.lat) * M_PER_DEG) <= PARKED_RADIUS_M);
}

const coord = (p, sep) => [p.lon.toFixed(6), p.lat.toFixed(6), p.alt.toFixed(1)].join(sep);

const isoTime = (startUtcUs, t) => new Date(Math.round(startUtcUs / 1000 + t * 1000)).toISOString();

function clock(seconds) {
  const s = Math.round(seconds);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

function trackName(track, index) {
  const base = track.callsign || track.model || `Track ${index + 1}`;
  return track.nickname && track.nickname !== base ? `${base} (${track.nickname})` : base;
}

function description(track, points, startUtcUs, labels) {
  let maxAlt = -Infinity;
  for (const p of points) if (p.alt > maxAlt) maxAlt = p.alt;
  const rows = [
    [labels.model, track.model],
    [labels.type, track.icaoType],
    [labels.pilot, track.nickname],
    // only a start time that came with the recording is worth showing; the old .jfs has none
    [labels.recorded, track.jfs2 && track.jfs2.startUtc ? isoTime(startUtcUs, points[0].t).slice(0, 19).replace('T', ' ') : ''],
    [labels.duration, clock(points[points.length - 1].t - points[0].t)],
    [labels.maxAlt, `${Math.round(maxAlt)} m (${Math.round(maxAlt / 0.3048)} ft)`],
  ];
  // Earth shows a description as HTML, so names from other players must not carry tags
  return rows.filter(([, v]) => v).map(([k, v]) => `${k}: ${String(v).replace(/[<>]/g, '')}`).join('\n');
}

function geometry(points, { variant, startUtcUs }) {
  const altitudeMode = points.every((p) => p.onGround) ? 'clampToGround' : 'absolute';
  const extrude = altitudeMode === 'absolute' ? '<extrude>1</extrude>' : '';

  if (variant === 'maps') {
    if (isParked(points)) return `<Point><altitudeMode>${altitudeMode}</altitudeMode><coordinates>${coord(points[0], ',')}</coordinates></Point>`;
    return `<LineString>${extrude}<tessellate>1</tessellate><altitudeMode>${altitudeMode}</altitudeMode><coordinates>\n${points.map((p) => coord(p, ',')).join('\n')}\n</coordinates></LineString>`;
  }

  return [
    `<gx:Track>${extrude}<altitudeMode>${altitudeMode}</altitudeMode>`,
    ...points.map((p) => `<when>${isoTime(startUtcUs, p.t)}</when>`),
    ...points.map((p) => `<gx:coord>${coord(p, ' ')}</gx:coord>`),
    '<ExtendedData><SchemaData schemaUrl="#flight"><gx:SimpleArrayData name="speed">',
    ...points.map((p) => `<gx:value>${p.speed.toFixed(1)}</gx:value>`),
    '</gx:SimpleArrayData></SchemaData></ExtendedData></gx:Track>',
  ].join('\n');
}

/**
 * @param tracks tracks with final frame times (see exportProject)
 * @param options variant 'earth' | 'maps', rebaseS (as for .jfs2), labels, title
 */
export function encodeKml(tracks, { variant = 'earth', rebaseS = 0, labels = KML_LABELS, title = 'JoinFS recording' } = {}) {
  const usable = tracks.map((track) => ({ track, points: positions(track) })).filter((x) => x.points.length);
  if (!usable.length) throw new Error('No track with a position to export.');

  const startUtcUs = startUtcFor(usable.map((x) => x.track), rebaseS);
  const text = { ...KML_LABELS, ...labels };
  const maxPoints = Math.max(2, Math.min(MAPS_POINTS_PER_TRACK, Math.floor(MAPS_POINTS_TOTAL / usable.length)));

  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">',
    '<Document>',
    `<name>${xml(title)}</name>`,
  ];
  if (variant !== 'maps') {
    out.push(`<Schema id="flight"><gx:SimpleArrayField name="speed" type="float"><displayName>${xml(text.speed)}</displayName></gx:SimpleArrayField></Schema>`);
  }

  usable.forEach(({ track, points }, i) => {
    const shown = variant === 'maps' ? simplifyTo(points, maxPoints) : thinByTime(points, EARTH_STEP_S);
    const icon = track.isAircraft === false ? 'placemark_circle' : 'airports';
    out.push(
      `<Style id="t${i}">`,
      `<IconStyle><color>${kmlColor(track.color)}</color><Icon><href>https://maps.google.com/mapfiles/kml/shapes/${icon}.png</href></Icon></IconStyle>`,
      `<LineStyle><color>${kmlColor(track.color)}</color><width>3</width></LineStyle>`,
      `<PolyStyle><color>${kmlColor(track.color, '40')}</color></PolyStyle>`,
      '</Style>',
      '<Placemark>',
      `<name>${xml(trackName(track, i))}</name>`,
      `<description>${xml(description(track, points, startUtcUs, text))}</description>`,
      `<styleUrl>#t${i}</styleUrl>`,
      geometry(shown, { variant, startUtcUs }),
      '</Placemark>',
    );
  });

  out.push('</Document>', '</kml>', '');
  return new TextEncoder().encode(out.join('\n'));
}

export const kmlFormat = {
  id: 'kml',
  label: 'KML for Google Earth and My Maps (.kml)',
  extensions: ['.kml'],
  encode: (tracks, options) => encodeKml(tracks, options),
};
