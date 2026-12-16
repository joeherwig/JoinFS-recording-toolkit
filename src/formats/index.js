// The app's format registry with the built-in formats registered. Import this, not the individual modules.

import { FormatRegistry } from './registry.js';
import { jfs2Format } from './jfs2.js';
import { jfsLegacyFormat } from './jfs-legacy.js';
import { gpxFormat } from './gpx.js';
import { kmlFormat } from './kml.js';

export const formats = new FormatRegistry();
formats.register(jfs2Format);
formats.register(jfsLegacyFormat);
formats.register(gpxFormat);
formats.register(kmlFormat);

export { FormatRegistry } from './registry.js';
