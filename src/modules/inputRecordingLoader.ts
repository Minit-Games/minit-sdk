import { isReplayRequested } from "./inputReplayStorage.js";

// Loaded on demand so hosted games never fetch the recorder or the replayer.
export function startInputRecording(): Promise<void> {
    if (isReplayRequested()) {
        return import("./inputReplay.js").then(
            (replay) => replay.startInputReplay(),
            () => {},
        );
    }
    return import("./inputRecording.js").then(
        (recording) => recording.startInputRecording(),
        () => {},
    );
}
