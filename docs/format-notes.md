# Recording format notes for this toolkit

The toolkit **writes `.jfs2`** (JoinFS 26.8 and later) and **reads `.jfs2` and the old `.jfs`**.

The authoritative specification is in the JoinFS repository: `docs/recording/jfs2/format-spec.md` (container and
rules) and `docs/network/jfp2/protocol.md` §9 (record bodies). This file only says what the toolkit does with it.

## Code

| File | What |
|---|---|
| `src/jfs2-container.js` | magic, blocks, CRC-32, records, index, footer; Deflate |
| `src/jfs2-codec.js` | record kinds to and from tracks |
| `src/jfs-codec.js` | reader for the old `.jfs` |
| `src/frame-types.js` | row types of the in-memory track model |

## Units

The file stores latitude, longitude, pitch, bank and heading in **radians**, altitude and elevation in **metres**
and the static CG height in **feet**. The track model keeps angles in **degrees**; everything else is unchanged.

## The track model

Positions fill typed-array columns. Variables, sim events and a change of aircraft during a track are rows with a
payload (`src/frame-types.js`), so trim and the event editor do not depend on the file format. What a file says beyond
that (owner, source application, simulator, start time, header metadata, variable names) is kept in `track.jfs2`.

## Reading `.jfs2`

- Compressed chunks are inflated with `DecompressionStream`, so decoding is asynchronous.
- An unfinished file (no footer) is read as far as it was written. After a damaged chunk nothing is applied until the
  next keyframe, whose snapshot restores the state. Both are reported as warnings.
- Records of unknown kinds are skipped and reported; **saving does not keep them**.

## Writing `.jfs2`

Like JoinFS's own recorder: one global time order, chunks of about 2 s, every fifth a keyframe with a snapshot,
variables written only when they change, chunks deflated when that is smaller, tracks closed, index and footer.

- Tracks without a position are left out.
- Strings are cut to the codec limits (callsign 32 bytes, model and livery 256, ICAO type and airline 8).
- Header: `app` is the toolkit; `sim` only if all tracks agree; other metadata keys are carried over. The start time
  follows the track that provides it through moving and trimming.
- An edited callsign or ICAO type also applies to a later change of aircraft within the track.

## Old `.jfs` files

Read only. Two position-frame layouts share version 21008 (with and without a 4-byte static CG height), and the
trailing strings differ between the FS2024 and other builds. Neither is declared in the file, so the reader tries the
candidates and keeps the one that parses cleanly; a doubtful case is reported as a warning. Non-aircraft objects of an
old file are not read and therefore not saved.

## Degenerate (0,0) position frames

Some recordings contain a frame at exactly `lat=0, lon=0`, most likely before the simulator delivered a first
position. The map treats it as a missing fix (`geo.js#isValidLatLon`); the frame is still saved. This is a
rendering-time filter, not data cleaning.

## GPX import

GPX import embeds the real `joinfs-gpx-to-jfs-webcomponent` converter (vendored at `src/vendor/joinfs-gpx-to-jfs.js`,
opened in a dialog by `src/components/jfs-converter-modal.js`) rather than reimplementing its ground clamping, derived
attitude and derived gear, flaps and lights. The converter writes `.jfs2`, which is decoded like any other recording.
