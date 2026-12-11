# Input recording format

Binary format written by `src/modules/inputRecorder/recorder.js` (the ES5 reference recorder the Minit app embeds) and read by `src/modules/inputRecorder/decode.ts`; `src/modules/inputReplay.ts` plays it back.

## Where it runs

- Only in the test environment (no host-injected `window.minit`); `initializeSDK()` lazily imports `modules/inputRecording.ts`, which starts the recorder with an in-memory sink. It stops when `reportResult()` logs `minit.result`.
- `?inputReplay=1` replays the recording stored by the dev panel's Replay / Load .bin instead of recording.
- Events whose target is inside an element carrying `data-minit-dev-ui` (every dev panel root) are not recorded, except key events on a non-editable target (a focused panel button), which still reach the game. A pointer whose `pointerdown` was recorded keeps being recorded over the panel, so replays never see a stuck pointer.

## Time model: frames, not milliseconds

- Every record carries its **frame position**: the number of rAF ticks so far. An event at position `p` was delivered before tick `p + 1`'s callbacks; that ordering is what a replay reproduces.
- Ticks are mostly implicit. The recorder keeps a reconstructed clock in 0.01 ms units and a **nominal interval** (the display's refresh interval). A tick whose real time is within 1 ms of `clock + nominal` is not written; the clock advances by exactly `nominal`.
- Any other tick is written: as one byte when the gap is 2–5 × nominal (dropped frames), else as a hitch with its gap. Writing a tick resyncs the clock to real time, so the clock never drifts more than 1 ms.
- The nominal interval is re-detected over the last 16 gaps (the fastest cluster of at least 6 gaps within 0.5 ms) and written as a rate record when it moves by more than 0.25 ms.
- Replay timestamps are `clock / 100` ms, so a game stepping on rAF time sees the recorded frame steps to within 1 ms.

## Layout

```
recording = header chunk*        (chunk 0 starts right after the header)
header    = "MINR" formatVersion:u8 recorderVersion:u8 headerLength:varint headerFields
chunk     = chunkMarker record*
record    = tag:u8 fd:varint payload      (except chunk markers and 0x80–0xBF)
```

- `fd` is the frame position delta to the previous record (usually 0 or 1).
- All integers are little-endian; `varint` is unsigned LEB128 (7 bits per byte, low group first, high bit = more), written with division so values above 2^31 fit. `zigzag` maps `n ≥ 0` to `2n` and `n < 0` to `-2n - 1`, then varint.

### Header fields (append-only)

| Field | Type |
|-------|------|
| startWallMs | varint (`Date.now()` at start) |
| viewportWidth, viewportHeight | varint (CSS px, `innerWidth`/`innerHeight`) |
| dpr | varint (`devicePixelRatio × 100`) |
| orientation | u8 (`screen.orientation.angle / 90`, 0–3) |
| visible | u8 (1 visible, 0 hidden) |

### Strings

A string field is `ref:varint`: `0` null, `1` inline (`byteLength:varint` + UTF-8), `2` inline and interned (gets the next intern id), `n ≥ 3` interned id `n - 3`. Strings ≤ 16 bytes are interned (up to 1024 per recording); longer text is inline and capped at 1024 bytes.

### Tags

| Channel | Tag | Payload after `fd` |
|---------|-----|---------|
| 0 meta | `0x00` chunk marker | no `fd`; `seq, dropped, frame, clock, nominal, internCount` (varints) |
| 0 meta | `0x01` sync | none; marks the position reached at a flush |
| 0 meta | `0x11` rate | `nominal:varint` (0.01 ms), applies to later ticks |
| 1 frame | `0x80–0xBF` | single byte, no `fd`: bits 4–5 = units − 2 (gap = 2–5 × nominal), bits 0–3 = `fd − 1` (1–16) |
| 1 frame | `0x10` hitch | `gap:varint` (0.01 ms since the previous tick) |
| 2 pointer | `0x20` down, `0x22` up | `pointerId:varint x:u16 y:u16 info:u8` |
| 2 pointer | `0x21` move | `pointerId:varint dx:zigzag dy:zigzag` |
| 2 pointer | `0x24` move, same pointer as the previous pointer record | `dx:zigzag dy:zigzag` |
| 2 pointer | `0x23` cancel | `pointerId:varint` |
| 3 keyboard | `0x30` down, `0x31` up | `code:str key:str flags:u8` |
| 4 text | `0x40` beforeinput, `0x41` input | `inputType:str data:str` |
| 4 text | `0x42`/`0x43`/`0x44` composition start/update/end | `data:str` |
| 5 viewport | `0x50` | `width:varint height:varint dpr100:varint orientation:u8` |
| 6 visibility | `0x60` | `visible:u8` |
| 7 motion | `0x70` | reserved, never emitted |

- Positions are on a 0–4095 grid: `clientX / viewportWidth`, `clientY / viewportHeight`, clamped. Moves are deltas from the pointer's last recorded position.
- Moves are recorded only while the pointer is pressed (between its recorded down and up/cancel), and only when the grid position changed.
- `pointerId` is written as `pointerId >>> 0`.
- Pointer `info`: bits 0–1 type (0 mouse, 1 pen, 2 touch, 3 other), bits 2–4 `button + 1`, bit 5 `isPrimary`.
- Key `flags`: bit 0 repeat, 1 shift, 2 ctrl, 3 alt, 4 meta, 5 isComposing. Android soft keyboards send `key: "Unidentified"`; their text arrives on the text channel.

### Chunks

- Every flush writes a sync record (if ticks passed) and emits one or more chunks of at most 12 288 bytes (16 KiB as base64). Chunk 0 carries the header; concatenating chunks in `seq` order is a valid recording.
- The chunk marker carries the frame position, clock, nominal interval and intern counter at its start, so a decoder resyncs after a lost chunk (`seq` gap). Pointer deltas stay wrong for a pointer until its next down/up.
- `dropped` is the cumulative count of records discarded because the buffer was full. Records are written atomically: one that does not fit is rolled back, and its intern definitions are not committed.

## Versioning rule

- Adding header fields at the end does not bump `formatVersion`; decoders skip unknown trailing header bytes via `headerLength`.
- Any new tag or change to a record payload bumps `formatVersion`. Decoders reject versions they do not know, because records carry no length and cannot be skipped.
- `recorderVersion` identifies the recorder build and is informational.
