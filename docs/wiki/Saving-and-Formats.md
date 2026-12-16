# Saving and Formats

## Save

**Save** (or **Ctrl+S**) writes **one `.jfs2` file containing all tracks of the project** (the recording format of JoinFS 26.8 and later), using the order:

1. every track's frame times plus its timeline offset,
2. what lies before 00:00 is cut (see [Editing Tracks](Editing-Tracks#the-0000-rule)),
3. plugin transforms, for example trim,
4. the earliest remaining frame is moved to time 0, so a trimmed file does not start with silence,
5. the file is encoded as `.jfs2`.

Your browser's save dialog asks for the place and name where it supports it, otherwise the file lands in the
downloads folder as `project.jfs2`.

## KML export (Google Earth, My Maps)

**Export KML** writes the tracks as they would be saved (time shifts and trimming apply). Choose where you want to look
at them:

| Choice | File | Contains |
|---|---|---|
| **Google Earth Pro (desktop app)** | `project.kml` | a timed track per aircraft (about one point per second) with ground speed; replay with the time slider, and use *Show Elevation Profile* for altitude and speed |
| **Google Earth in the browser, My Maps** | `project-web.kml` | a simplified line per aircraft without times, a marker for one that never moved; made to stay below the 5 MB import limit |

Each track carries its callsign, colour, aircraft, **pilot nickname**, duration and highest altitude. Keep the names in
mind before sharing the file or the map.

- Altitudes are those of the simulator, above sea level. Google's terrain differs a little, so an aircraft close to the
  ground can appear slightly above or below it. A track that is on the ground throughout is placed on the terrain.
- Times come from the recording's start time. Old `.jfs` files have none: alone they are dated at the moment of the
  export, together with a `.jfs2` file they are placed relative to that one, as on the timeline.
- **Replay needs Google Earth Pro.** Google Earth in the browser (earth.google.com) does not play timed tracks.
- KML cannot be imported, so keep the `.jfs2` file as well.

## What can be opened

| File | From | Opened | Saved as |
|---|---|---|---|
| `.jfs2` | JoinFS 26.8 and later | yes | `.jfs2` |
| `.jfs` | JoinFS before 26.8 | yes | `.jfs2` (the old format is no longer written) |

A saved file keeps position, attitude, velocity, angular velocity, acceleration, control positions, state flags, ground
height, gear/flaps/light and other variables, sim events, changes of aircraft during a track, boats and vehicles, the
pilot names, the recording's start time and the file's own notes. Record types a newer JoinFS may add are skipped with
a warning and are not written back.

A `.jfs2` file that was cut off (for example by a crash during recording) opens as far as it was written, with a
warning. Saving it gives a complete file.

Details are in `docs/format-notes.md` in the repository.

## GPX import

A `.gpx` file needs timestamps (a replay needs time). The converter dialog lets you choose the aircraft (ICAO type,
callsign, livery) and the conversion options, and derives attitude, speed, ground contact and gear,
flaps and lights from the track. Its result becomes a normal track you can move, trim and save with the others.

The converter is the separate
[joinfs-gpx-to-jfs-webcomponent](https://github.com/joeherwig/joinfs-gpx-to-jfs-webcomponent), included unchanged in
`src/vendor/`.

## IGC import

An `.igc` file (the log of a glider flight recorder) is imported by the **igc** plugin. The dialog is the GPX one with a
flight summary on top (pilot, glider, date, fixes, duration) and the form **prefilled from the IGC header**:

| Form field | Taken from |
|---|---|
| Callsign | competition id, else glider id |
| Model | glider type |
| Nickname | pilot |
| ICAO type | `GLID` (generic glider; change it to e.g. `AS21` if you know it) |
| Category | glider |

The conversion is done by the same GPX converter, so ground contact, attitude, gear, flaps and lights are derived the same
way; altitude is the GNSS altitude (pressure altitude for 2D fixes). The component behind it is
[joinfs-igc-to-jfs-webcomponent](https://github.com/joeherwig/joinfs-igc-to-jfs-webcomponent), which also works on its own
and where the file details are documented.

## Formats are modules

Import and export formats register themselves in a registry (`src/formats/`); the app never reads bytes itself. Adding
a format means adding a module. See [Plugin Concept](Plugin-Concept).
