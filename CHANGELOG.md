# Changelog

## Unreleased

- **KML export** for Google Earth and Google My Maps (toolbar button *Export KML*). The Google Earth Pro file has time
  stamps and ground speed, so the flight can be replayed; the file for Google Earth in the browser and My Maps holds
  simplified lines below the 5 MB import limit. Time shifts and trimming apply as when saving. English and German.
- **JoinFS 26.8 recordings (`.jfs2`).** The toolkit opens them and now **saves only `.jfs2`**; JoinFS before 26.8 cannot
  open the saved files. Old `.jfs` files can still be opened. The FS2024 / other build selector is gone (`.jfs2` has one
  layout). Boats and vehicles, changes of aircraft during a track and the recording's start time are now kept, and
  files cut off by a crash open as far as they were written. GPX and IGC import produce `.jfs2` through the updated
  converter components.

- **Event editor** (plugin `event-editor`): the track menu gets *Edit gear, flaps and light events*. Every signal has its own lane in the
  track row (rows grow taller while the editor is open); markers are selected and dragged with mouse, touch or pen, and a responsive
  panel lists the events and offers add at playhead, delete, nudge, time entry and undo. A channel never gets a no-op event: only
  changes that differ from the state at that point can be added, markers stop at their same-lane neighbours, events that become
  redundant are removed. The *Force on ground* checkbox sets the on-ground flag of the whole track (for hiking / car tracks as ground
  targets); unchecked keeps the imported flags. **Done** applies everything as one undoable step. Press ? for help. English and German.
- Timeline: vertical zoom (**↕+** / **↕−** buttons, Alt + wheel over the chart, or Shift + wheel over the track names) makes the track rows taller or shorter.
- Host API (additive, still v1): `ctx.variables` (gear / flaps / light state changes per channel, edit rules, write-back),
  `ctx.ui.registerTimelinePointer(handler)` (claim pointer gestures in track rows), `ctx.ui.requestRowHeight(px)`,
  `registerTimelineLayer({ replacesEvents })`, shortcut option `first`. Plugin modals also close on a click on the backdrop.

- **Edit aircraft** (plugin `edit-aircraft`): the track menu gets *Edit aircraft type, callsign, nickname, altitude* (pen icon). A
  responsive form with automatic light / dark theme, in English and German, changes the ICAO type, the callsign / tail number, the pilot
  nickname and shifts the track so it starts at a given altitude (ft or m), with a *Fetch ground altitude at position* button (terrain height
  from open-meteo.com, as in the GPX import). One undoable step, saved with the recording.
- Host API (additive, still v1): `ctx.tracks.patch(id, { callsign, nickname, icaoType })`.

- **Ground height** (plugin `ground-height`): the track menu gets *Ground height: show / hide* (terrain drawn in the track's ALT lane,
  looked up once from open-meteo.com and cached, undoable) and *Altitude and ground profile…*, a large zoomable and scrollable
  diagram of one aircraft's altitude, the terrain and the height above ground. Based on the new component
  [joinfs-ground-height-webcomponent](https://github.com/joeherwig/joinfs-ground-height-webcomponent), vendored into the plugin folder.
- Host API (additive, still v1): `ctx.ui.openModal({ title, onClose })` for a large modal window, `ctx.i18n.locale`, and timeline layers
  receive `altitudeY(metres)` on the scale of the ALT lane. `runTrackAction` now waits for an action that returns a promise.

- **IGC import** (plugin `igc`): `.igc` glider flight logs open like GPX tracks, with a flight summary and the form prefilled from
  the IGC header (competition id or glider id, glider type, pilot, ICAO type `GLID`, category glider). Based on the new
  component [joinfs-igc-to-jfs-webcomponent](https://github.com/joeherwig/joinfs-igc-to-jfs-webcomponent), vendored into the
  plugin folder.
- The converter dialogs embedded in the toolkit no longer ask for the target format (FS2024 or other); the toolbar's build
  selector decides when saving. This applies to GPX and IGC.
- Plugins can open converter dialogs through `decodeCtx.convert(file, { tag, script, title })` in their format's `decode`.
- `src/components/jfs-gpx-modal.js` is now the generic `jfs-converter-modal.js`.

## 1.0.0

First stable release. The toolkit opens JoinFS recordings, shows them on a map and a timeline, lets you line up,
pin and trim tracks, and saves one `.jfs` that current JoinFS replays.

### Highlights

- **Reads every `.jfs` in the wild.** JoinFS files all say version 21008 but come in two layouts (96-byte and 100-byte
  position frames). The reader probes both, shows which one it found, and refuses files that fit neither with a
  message listing what was tried.
- **Writes the layout current JoinFS reads.** Position frames are 96 bytes; the static CG height that current JoinFS
  no longer stores is dropped, with a notice when an older file loses it.
- **Keeps more of the recording.** Angular velocity, acceleration, control positions and the full state flags now
  survive load and save, together with the gear, flaps, light and other variable frames.
- **Plugins.** Everything beyond viewing, playing, moving, removing and saving is a plugin that loads by itself and is
  skipped if missing or broken. The first two plugins:
  - **Pin:** lock a track so it cannot be moved in time.
  - **Trim:** cut the start and end off a track with a range bar, `Start = playhead` / `End = playhead` buttons and a
    live summary. The map and the timeline show the track as it will be saved; the cut happens on save and the
    gear, flaps, lights and names from before the new start are written again at the start so the replay begins in
    the right state.
- **The timeline's 00:00 is where the file starts.** Moving a track so that part of it lies before 00:00 cuts that
  part on save (shown as cut in the views); moving it back restores it. Other tracks keep their timeline positions.
- **Undo and redo** for every change (move, remove, pin, trim): Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y, and toolbar buttons.
- **Zoom hotkeys:** **+** and **−** (also on the number pad) zoom the map like its buttons.
- **Track menu** on right-click of a track row and on a ⋮ button in the timeline header, with icons supplied by the
  plugins.
- **Formats are modules.** Import and save go through a formats registry that picks the format by content.
- **GPX import** through the embedded converter, which now writes the current JoinFS layout.
- **Documentation.** User guide, plugin concept and plugin authoring guide in `docs/wiki`.

### Fixes

- Typing a space in the GPX import form no longer toggles playback: keyboard shortcuts now ignore every text-entry
  context, including inputs inside shadow roots and open dialogs.
- The timeline's ruler, event markers and lines were drawn in a fixed light colour and vanished on the light theme;
  they now follow the theme and redraw when it changes.
- The GPX converter dialog now follows the toolkit's `?lang=` language instead of only the browser language.
- Esc closes the open menu or dialog without applying anything, wherever the focus is.
- Hard-coded timeline and dialog strings now go through the translator (English and German).
- Warning text is shown as text, never as markup.

### Changes

- The main script `src/app.js` is now `src/joinfs-recorder-toolkit.js`, so it cannot be confused with other `app.js`
  or `map.js` files on a page.
- The project was renamed from `joinfs-jfs-toolkit` to `JoinFS-recording-toolkit`.
- The "clear selection" toolbar button is gone; Esc or a click on the empty map does the same.
- Saving no longer shifts a project only when times are negative: the earliest remaining frame of the result is
  always moved to time 0.

### Known limitations

- Replaying a file with several aircraft in JoinFS and watching it on a websocket-fed map can show only one aircraft:
  JoinFS keys websocket updates by the owner node, which the replayed aircraft share. This is a JoinFS issue, not a
  file problem, and is not fixed here.
- Non-aircraft objects (scenery) are not preserved. Livery is kept only in the FS2024 build variant.
- Only gear, flaps and lights get event markers.
- Not built yet: editing single gear, flaps and light events, flight analytics, a Plugins dialog (switch plugins on
  and off, add by URL), a map layer hook for plugins (a trimmed range is not marked on the map beyond hiding the cut
  part), and the JFS2 format.
