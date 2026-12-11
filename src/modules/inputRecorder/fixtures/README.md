# Input recording golden fixtures

Each `<name>.json` scenario is replayed through the recorder; `<name>.bin` holds the exact bytes it must produce (all sink chunks concatenated). Format: [`docs/input-recording.md`](../../../../docs/input-recording.md).

- `start`: environment when `start()` runs: `Date.now()`, `performance.now()`, `innerWidth`, `innerHeight`, `devicePixelRatio`, `document.visibilityState`. Screen orientation angle is 0.
- The recorder is created with `frameSource: "external"`; then the steps run in order, then `stop()`.
- `{ "tick": t }`: `tick(t)` with `t` as the rAF timestamp.
- `{ "event": type, "props": {...} }`: an event of that type with those properties, dispatched on `window`.
- `{ "visibilityState": state }`: `document.visibilityState` becomes `state`, then `visibilitychange` is dispatched on `document`.
- Regenerate the `.bin` files only for an intended format change: `UPDATE_INPUT_RECORDING_FIXTURES=1 npx jest src/modules/inputRecorder`.
