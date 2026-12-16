// `.jfs2` format module (JoinFS 26.8 and later): wraps src/jfs2-codec.js.

import { decodeJfs2File, encodeJfs2File } from '../jfs2-codec.js';
import { isJfs2 } from '../jfs2-container.js';
import { colorForTrackId } from '../colors.js';

export const jfs2Format = {
  id: 'jfs2',
  label: 'JoinFS recording (.jfs2)',
  extensions: ['.jfs2'],

  sniff(u8, name = '') {
    if (isJfs2(u8)) return 1;
    return /\.jfs2$/i.test(name) ? 0.2 : 0; // let decode produce the precise error for a .jfs2
  },

  async decode(arrayBuffer, { name = '' } = {}) {
    const result = await decodeJfs2File(arrayBuffer, { sourceFileName: name });
    for (const t of result.tracks) t.color = colorForTrackId(t.id);
    return result;
  },

  encode(tracks, options = {}) {
    return encodeJfs2File(tracks, options);
  },
};
