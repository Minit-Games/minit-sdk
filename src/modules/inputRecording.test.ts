import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from "node:util";

if (typeof (globalThis as { TextDecoder?: unknown }).TextDecoder === "undefined") {
    (globalThis as { TextDecoder?: unknown }).TextDecoder = NodeTextDecoder as unknown as typeof globalThis.TextDecoder;
}
if (typeof (globalThis as { TextEncoder?: unknown }).TextEncoder === "undefined") {
    (globalThis as { TextEncoder?: unknown }).TextEncoder = NodeTextEncoder as unknown as typeof globalThis.TextEncoder;
}

import { decodeInputRecording } from "./inputRecorder/decode";

async function loadModules() {
    jest.resetModules();
    const recording = await import("./inputRecording");
    const { initializeSDK } = await import("../index");
    const { reportResult } = await import("./result");
    return { ...recording, initializeSDK, reportResult };
}

function flushImports(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function dispatch(type: string, props: Record<string, unknown>, target: EventTarget = document.body): void {
    const event = new Event(type, { bubbles: true, cancelable: true });
    for (const [key, value] of Object.entries(props)) {
        Object.defineProperty(event, key, { value });
    }
    target.dispatchEvent(event);
}

function pointer(pointerId: number, clientX: number, clientY: number): Record<string, unknown> {
    return { pointerId, pointerType: "touch", clientX, clientY, button: 0, isPrimary: true };
}

function devUi(): HTMLElement {
    const panel = document.createElement("div");
    panel.setAttribute("data-minit-dev-ui", "");
    const input = document.createElement("input");
    panel.append(input);
    document.body.append(panel);
    return panel;
}

beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["setTimeout", "clearTimeout"] });
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete window.minit;
    window.history.replaceState({}, "", "/");
    document.body.innerHTML = "";
});

describe("input recording environment", () => {
    it.each(["app", "web"])("records nothing when the host environment is %s", async (environment) => {
        window.minit = { environment } as never;
        const { startInputRecording, initializeSDK, getInputRecordingStats } = await loadModules();

        startInputRecording();
        initializeSDK();
        await flushImports();

        expect(getInputRecordingStats()).toBeUndefined();
    });

    it("starts recording from initializeSDK() in the test environment", async () => {
        const { initializeSDK, getInputRecordingStats } = await loadModules();

        initializeSDK();
        await flushImports();

        expect(getInputRecordingStats()?.recording).toBe(true);
    });
});

describe("input recording session", () => {
    it("ignores input inside dev UI but keeps a pointer pressed outside it", async () => {
        const { startInputRecording, getInputRecordingBytes } = await loadModules();
        startInputRecording();
        const panel = devUi();
        const input = panel.querySelector("input")!;

        dispatch("pointerdown", pointer(1, 10, 10), panel);
        dispatch("pointermove", pointer(1, 50, 50), panel);
        dispatch("pointerup", pointer(1, 50, 50), panel);
        dispatch("keydown", { code: "KeyA", key: "a" }, input);
        dispatch("keyup", { code: "KeyA", key: "a" }, input);
        dispatch("pointerdown", pointer(2, 100, 100));
        dispatch("pointermove", pointer(2, 200, 200), panel);
        dispatch("pointerup", pointer(2, 200, 200), panel);
        dispatch("keydown", { code: "KeyB", key: "b" });

        const records = decodeInputRecording(getInputRecordingBytes()).records.filter(
            (record) => record.channel === "pointer" || record.channel === "key",
        );
        expect(records.map((record) => [record.channel, (record as { kind: string }).kind, (record as { pointerId?: number }).pointerId])).toEqual([
            ["pointer", "down", 2],
            ["pointer", "move", 2],
            ["pointer", "up", 2],
            ["key", "down", undefined],
        ]);
        expect(records[3]).toMatchObject({ code: "KeyB", key: "b" });
    });

    it("stops recording when reportResult() reports a result", async () => {
        const { startInputRecording, getInputRecordingStats, reportResult } = await loadModules();
        startInputRecording();
        dispatch("pointerdown", pointer(1, 10, 10));

        reportResult(42);
        dispatch("pointerup", pointer(1, 10, 10));
        dispatch("keydown", { code: "KeyA", key: "a" });

        expect(getInputRecordingStats()).toMatchObject({ recording: false, counts: { pointer: 1, key: 0 } });
    });

    it("keeps recording after reportResult(NaN)", async () => {
        const { startInputRecording, getInputRecordingStats, reportResult } = await loadModules();
        startInputRecording();

        reportResult(NaN);
        dispatch("keydown", { code: "KeyA", key: "a" });

        expect(getInputRecordingStats()).toMatchObject({ recording: true, counts: { key: 1 } });
    });

    it("starts a fresh recording on reset", async () => {
        const { startInputRecording, getInputRecordingStats, resetInputRecording, reportResult } = await loadModules();
        startInputRecording();
        dispatch("keydown", { code: "KeyA", key: "a" });
        reportResult(1);

        resetInputRecording();

        expect(getInputRecordingStats()).toMatchObject({ recording: true, counts: { key: 0 } });
        dispatch("keydown", { code: "KeyA", key: "a" });
        expect(getInputRecordingStats()?.counts.key).toBe(1);
    });
});

describe("input replay request", () => {
    it("replays instead of recording with ?inputReplay=1", async () => {
        window.history.replaceState({}, "", "/?inputReplay=1");
        jest.spyOn(console, "error").mockImplementation(() => {});
        const { initializeSDK, getInputRecordingStats } = await loadModules();

        initializeSDK();
        await flushImports();

        expect(getInputRecordingStats()).toBeUndefined();
    });
});
