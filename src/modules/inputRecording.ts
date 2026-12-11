import { createInputRecorder } from "./inputRecorder/recorder.js";
import { isTestEnvironment } from "../utils.js";
import { subscribeTrackedEntries } from "./trackDevBuffer.js";

export const DEV_UI_ATTRIBUTE = "data-minit-dev-ui";

const RESULT_EVENT_KEY = "minit.result";

const FLUSH_INTERVAL_MS = 3000;

export interface RecordedChunk {
    seq: number;
    dropped: number;
    bytes: Uint8Array;
    base64: string;
}

export interface InputRecordingStats {
    recording: boolean;
    durationMs: number;
    bytes: number;
    base64Bytes: number;
    dropped: number;
    chunks: number;
    counts: Record<"frame" | "pointer" | "key" | "text" | "viewport" | "visibility", number>;
}

interface InputRecorder {
    start(): void;
    stop(): void;
    flush(): void;
    tick(time: number): void;
    stats(): InputRecordingStats;
}

interface Session {
    recorder: InputRecorder;
    chunks: RecordedChunk[];
    unsubscribe: () => void;
}

let session: Session | undefined;

export function startInputRecording(): void {
    if (session || typeof window === "undefined" || !isTestEnvironment()) {
        return;
    }
    session = createSession();
}

function createSession(): Session {
    const chunks: RecordedChunk[] = [];
    const recorder = createInputRecorder({
        sink: (chunk: RecordedChunk) => chunks.push(chunk),
        flushIntervalMs: FLUSH_INTERVAL_MS,
        ignoreSelector: `[${DEV_UI_ATTRIBUTE}]`,
    }) as InputRecorder;
    recorder.start();
    const unsubscribe = subscribeTrackedEntries((entry) => {
        if (entry.kind === "event" && entry.key === RESULT_EVENT_KEY) {
            unsubscribe();
            recorder.stop();
        }
    });
    return { recorder, chunks, unsubscribe };
}

export function isInputRecording(): boolean {
    return session !== undefined;
}

export function getInputRecordingStats(): InputRecordingStats | undefined {
    return session?.recorder.stats();
}

export function getInputRecordingBytes(): Uint8Array<ArrayBuffer> {
    if (!session) {
        return new Uint8Array(0);
    }
    session.recorder.flush();
    const total = session.chunks.reduce((sum, chunk) => sum + chunk.bytes.length, 0);
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of session.chunks) {
        bytes.set(chunk.bytes, offset);
        offset += chunk.bytes.length;
    }
    return bytes;
}

export function resetInputRecording(): void {
    if (!session) {
        return;
    }
    session.unsubscribe();
    session.recorder.stop();
    session = createSession();
}
