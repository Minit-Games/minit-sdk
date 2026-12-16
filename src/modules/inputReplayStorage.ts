import { isTestEnvironment } from "../utils.js";

export const INPUT_REPLAY_PARAM = "inputReplay";

const STORAGE_KEY = "minit-input-recording-last";
const SEED_STORAGE_KEY = "minit-input-recording-seed";

export function saveRecordingForReplay(bytes: Uint8Array, seed?: string): boolean {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    try {
        localStorage.setItem(STORAGE_KEY, btoa(binary));
        if (seed === undefined) {
            localStorage.removeItem(SEED_STORAGE_KEY);
        } else {
            localStorage.setItem(SEED_STORAGE_KEY, seed);
        }
        return true;
    } catch {
        return false;
    }
}

export function loadReplaySeed(): string | undefined {
    if (!isTestEnvironment() || !isReplayRequested()) {
        return undefined;
    }
    try {
        return localStorage.getItem(SEED_STORAGE_KEY) ?? undefined;
    } catch {
        return undefined;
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
