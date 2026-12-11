export const INPUT_REPLAY_PARAM = "inputReplay";

const STORAGE_KEY = "minit-input-recording-last";

export function saveRecordingForReplay(bytes: Uint8Array): boolean {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    try {
        localStorage.setItem(STORAGE_KEY, btoa(binary));
        return true;
    } catch {
        return false;
    }
}

export function loadRecordingForReplay(): Uint8Array | undefined {
    let base64: string | null = null;
    try {
        base64 = localStorage.getItem(STORAGE_KEY);
    } catch {
        return undefined;
    }
    if (!base64) {
        return undefined;
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

export function isReplayRequested(): boolean {
    return typeof window !== "undefined" && new URLSearchParams(window.location.search).get(INPUT_REPLAY_PARAM) === "1";
}
