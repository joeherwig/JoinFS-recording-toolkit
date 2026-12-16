// Old `.jfs` format module (JoinFS before 26.8), import only: wraps src/jfs-codec.js (see docs/format-notes.md for
// the two position-frame layouts). Sniffing is deliberately weak - the old format has no magic number, only a
// plausible version int16 - so JFS2, which has one, always outranks it.

import { decodeJfsFile } from '../jfs-codec.js';
import { colorForTrackId } from '../colors.js';

export const jfsLegacyFormat = {
  id: 'jfs-legacy',
  label: 'JoinFS recording before 26.8 (.jfs)',
  extensions: ['.jfs'],

  sniff(u8, name = '') {
    if (u8.length < 6) return 0;
    const version = new DataView(u8.buffer, u8.byteOffset, u8.length).getInt16(0, true);
    const plausible = version >= 10022 && version <= 29999;
    if (!plausible) return /\.jfs$/i.test(name) ? 0.2 : 0; // let decode produce the precise error for a .jfs
    return /\.jfs$/i.test(name) ? 0.6 : 0.4;
  },

  decode(arrayBuffer, { name = '' } = {}) {
    const { tracks, warnings, layout, version } = decodeJfsFile(arrayBuffer, { sourceFileName: name });
    for (const t of tracks) t.color = colorForTrackId(t.id);
    return { tracks, warnings, info: { layout, version } };
  },
};
