// Row types of the in-memory track model (`track.frames.types`). Position rows fill the position columns; every
// other row keeps its data in `frames.opaquePayload`. The numbers 0-13 are those of the old `.jfs` format.

export const FRAME_TYPE = {
  OBJECT_POSITION: 0,
  AIRCRAFT_POSITION: 1,
  SIM_EVENT: 10,         // payload: eventId u32, data u32
  INTEGER_VARIABLES: 11, // payload: count u16, then id u32 + i32
  FLOAT_VARIABLES: 12,   // payload: count u16, then id u32 + f32
  STRING8_VARIABLES: 13, // payload: count u16, then id u32 + 7-bit length-prefixed UTF-8
  IDENTITY: 20,          // a change of aircraft/callsign during a track; payload: the JFS2 identity body
};
