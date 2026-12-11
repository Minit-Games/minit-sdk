import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TextDecoder as NodeTextDecoder } from "node:util";

if (typeof (globalThis as { TextDecoder?: unknown }).TextDecoder === "undefined") {
    (globalThis as { TextDecoder?: unknown }).TextDecoder = NodeTextDecoder as unknown as typeof globalThis.TextDecoder;
}

import { createInputRecorder } from "./recorder.js";
import { decodeInputRecording, type DecodedRecording } from "./decode";

const FIXTURES = join(__dirname, "fixtures");
const GRID_STEP = 1 / 4095;
const CHUNK_MAX_BYTES = 12288;

interface Chunk {
    seq: number;
    dropped: number;
    bytes: Uint8Array;
    base64: string;
}

interface RecorderStats {
    recording: boolean;
    dropped: number;
    chunks: number;
    counts: { pointer: number; key: number; frame: number };
}

interface Recorder {
    start(): void;
    stop(): void;
    flush(): void;
    tick(time: number): void;
    stats(): RecorderStats;
}

interface ScenarioStart {
    dateNow: number;
    performanceNow: number;
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
    visibilityState: DocumentVisibilityState;
}

type Props = Record<string, string | number | boolean>;

type Step = { tick: number } | { event: string; props: Props } | { visibilityState: DocumentVisibilityState };

interface Scenario {
    description: string;
    start: ScenarioStart;
    steps: Step[];
}

let visibility: DocumentVisibilityState = "visible";
const overridden: Array<[object, string, PropertyDescriptor | undefined]> = [];

function override(target: object, key: string, value: unknown): void {
    overridden.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
    Object.defineProperty(target, key, { configurable: true, value });
}

function applyStart(start: ScenarioStart): void {
    jest.spyOn(Date, "now").mockReturnValue(start.dateNow);
    jest.spyOn(performance, "now").mockReturnValue(start.performanceNow);
    override(window, "innerWidth", start.innerWidth);
    override(window, "innerHeight", start.innerHeight);
    override(window, "devicePixelRatio", start.devicePixelRatio);
    visibility = start.visibilityState;
}

function dispatch(type: string, props: Props, target: EventTarget = window): void {
    const event = new Event(type, { bubbles: true, cancelable: true });
    for (const [key, value] of Object.entries(props)) {
        Object.defineProperty(event, key, { value });
    }
    target.dispatchEvent(event);
}

function pointer(type: string, pointerId: number, clientX: number, clientY: number): Props {
    return { pointerId, pointerType: "touch", clientX, clientY, button: type === "pointermove" ? -1 : 0, isPrimary: true };
}

function createRecorder(chunks: Chunk[], options: Record<string, unknown> = {}): Recorder {
    return createInputRecorder({
        sink: (chunk: Chunk) => chunks.push(chunk),
        frameSource: "external",
        ...options,
    }) as Recorder;
}

function concat(chunks: Chunk[]): Uint8Array {
    const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.bytes.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk.bytes, offset);
        offset += chunk.bytes.length;
    }
    return bytes;
}

function runScenario(scenario: Scenario): Chunk[] {
    const chunks: Chunk[] = [];
    applyStart(scenario.start);
    const recorder = createRecorder(chunks);
    recorder.start();
    for (const step of scenario.steps) {
        if ("tick" in step) {
            recorder.tick(step.tick);
        } else if ("event" in step) {
            dispatch(step.event, step.props);
        } else {
            visibility = step.visibilityState;
            document.dispatchEvent(new Event("visibilitychange"));
        }
    }
    recorder.stop();
    return chunks;
}

function loadScenario(name: string): Scenario {
    return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as Scenario;
}

function eventRecords(decoded: DecodedRecording): Array<Record<string, unknown>> {
    return decoded.records.filter((record) => record.channel !== "chunk" && record.channel !== "frame") as unknown as Array<
        Record<string, unknown>
    >;
}

function expectedEvents(scenario: Scenario): Array<Record<string, unknown>> {
    const { innerWidth, innerHeight } = scenario.start;
    const expected: Array<Record<string, unknown>> = [];
    let frame = 0;
    for (const step of scenario.steps) {
        if ("tick" in step) {
            frame++;
        } else if ("visibilityState" in step) {
            expected.push({ frame, channel: "visibility", visible: step.visibilityState === "visible" });
        } else if (step.event.startsWith("pointer")) {
            const { props } = step;
            const kind = step.event.slice("pointer".length);
            const position = {
                pointerId: props.pointerId,
                x: (props.clientX as number) / innerWidth,
                y: (props.clientY as number) / innerHeight,
            };
            expected.push(
                kind === "move"
                    ? { frame, channel: "pointer", kind, ...position }
                    : { frame, channel: "pointer", kind, ...position, pointerType: props.pointerType, button: props.button, isPrimary: props.isPrimary },
            );
        } else {
            const { props } = step;
            expected.push({
                frame,
                channel: "key",
                kind: step.event.slice("key".length),
                code: props.code,
                key: props.key,
                repeat: !!props.repeat,
                shift: !!props.shiftKey,
                ctrl: !!props.ctrlKey,
                alt: !!props.altKey,
                meta: !!props.metaKey,
                isComposing: !!props.isComposing,
            });
        }
    }
    return expected;
}

function withoutPosition(record: Record<string, unknown>): Record<string, unknown> {
    const { x, y, t, ...rest } = record;
    void x;
    void y;
    void t;
    return rest;
}

const SCENARIOS = readdirSync(FIXTURES)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length));

beforeEach(() => {
    visibility = "visible";
    jest.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    for (const [target, key, descriptor] of overridden.splice(0).reverse()) {
        if (descriptor) {
            Object.defineProperty(target, key, descriptor);
        } else {
            delete (target as Record<string, unknown>)[key];
        }
    }
    document.body.innerHTML = "";
});

describe("golden fixtures", () => {
    it("has scenarios", () => {
        expect(SCENARIOS.length).toBeGreaterThan(0);
    });

    it.each(SCENARIOS)("%s records the expected bytes", (name) => {
        const bytes = concat(runScenario(loadScenario(name)));
        const file = join(FIXTURES, `${name}.bin`);
        if (process.env.UPDATE_INPUT_RECORDING_FIXTURES) {
            writeFileSync(file, bytes);
        }

        expect(Buffer.from(bytes).toString("hex")).toBe(readFileSync(file).toString("hex"));
    });

    it.each(SCENARIOS)("%s decodes back to the scripted input", (name) => {
        const scenario = loadScenario(name);
        const chunks = runScenario(scenario);
        const decoded = decodeInputRecording(concat(chunks));

        expect(decoded.header).toEqual({
            formatVersion: 2,
            recorderVersion: 2,
            startWallMs: scenario.start.dateNow,
            viewport: { width: scenario.start.innerWidth, height: scenario.start.innerHeight, dpr: scenario.start.devicePixelRatio, orientation: 0 },
            visible: scenario.start.visibilityState === "visible",
        });
        expect(decoded.stats).toMatchObject({ chunks: chunks.length, missingChunks: 0, truncated: false, dropped: 0 });

        const actual = eventRecords(decoded);
        const expected = expectedEvents(scenario);
        expect(actual.map(withoutPosition)).toEqual(expected.map(withoutPosition));
        actual.forEach((record, i) => {
            if ("x" in expected[i]) {
                expect(Math.abs((record.x as number) - (expected[i].x as number))).toBeLessThanOrEqual(GRID_STEP);
                expect(Math.abs((record.y as number) - (expected[i].y as number))).toBeLessThanOrEqual(GRID_STEP);
            }
        });

        const ticks = scenario.steps.flatMap((step) => ("tick" in step ? [step.tick] : []));
        const frames = decoded.records.filter((record) => record.channel === "frame");
        expect(frames.map((record) => record.frame)).toEqual(ticks.map((_, i) => i + 1));
        frames.forEach((record, i) => {
            const gap = ticks[i] - (i === 0 ? scenario.start.performanceNow : ticks[i - 1]);
            expect(Math.abs((record as { dt: number }).dt - gap)).toBeLessThanOrEqual(1);
        });
        expect(decoded.stats.frames).toBe(ticks.length);
        expect(Math.abs(decoded.stats.durationMs - (ticks[ticks.length - 1] - scenario.start.performanceNow))).toBeLessThanOrEqual(1);
    });
});

describe("truncated recording", () => {
    it("flags a cut-off final record and keeps every earlier record", () => {
        const full = decodeInputRecording(readFileSync(join(FIXTURES, "drag.bin")));
        expect(full.records[full.records.length - 1]).toMatchObject({ channel: "pointer", kind: "up" });

        const bytes = readFileSync(join(FIXTURES, "drag.bin"));
        const cut = decodeInputRecording(bytes.subarray(0, bytes.length - 2));

        expect(cut.stats.truncated).toBe(true);
        expect(cut.records).toEqual(full.records.slice(0, -1));
    });
});

describe("corrupt recording", () => {
    it("rejects a frame position too large to expand instead of allocating it", () => {
        const bytes = readFileSync(join(FIXTURES, "drag.bin"));
        const corrupt = new Uint8Array([...bytes, 0x01, 0xff, 0xff, 0xff, 0xff, 0x0f]);

        expect(() => decodeInputRecording(corrupt)).toThrow(/frame position/);
    });
});

function setViewport(width: number, height: number): void {
    applyStart({ dateNow: 1765411200000, performanceNow: 0, innerWidth: width, innerHeight: height, devicePixelRatio: 1, visibilityState: "visible" });
}

describe("chunking", () => {
    const record = (recorder: Recorder, moves: number) => {
        for (let i = 0; i < moves; i++) {
            if (i % 50 === 0) {
                recorder.tick(i);
            }
            dispatch("pointermove", pointer("pointermove", 1, i % 2 === 0 ? 100 : 200, i % 2 === 0 ? 100 : 200));
        }
    };

    function recordInChunks(): Chunk[] {
        jest.useFakeTimers();
        setViewport(400, 400);
        const chunks: Chunk[] = [];
        const recorder = createRecorder(chunks, { capacity: 1 << 20 });
        recorder.start();
        dispatch("pointerdown", pointer("pointerdown", 1, 0, 0));
        record(recorder, 8000);
        recorder.flush();
        record(recorder, 8000);
        dispatch("pointerup", pointer("pointerup", 1, 50, 50));
        recorder.stop();
        return chunks;
    }

    it("splits flushes into bounded chunks whose concatenation decodes", () => {
        const chunks = recordInChunks();

        expect(chunks.length).toBeGreaterThanOrEqual(4);
        expect(chunks.map((chunk) => chunk.seq)).toEqual(chunks.map((_, i) => i));
        for (const chunk of chunks) {
            expect(chunk.bytes.length).toBeLessThanOrEqual(CHUNK_MAX_BYTES);
            expect(chunk.base64.length).toBeLessThanOrEqual(16384);
            expect(chunk.base64).toBe(Buffer.from(chunk.bytes).toString("base64"));
        }
        expect(Buffer.from(chunks[0].bytes.subarray(0, 4)).toString("latin1")).toBe("MINR");
        for (const chunk of chunks.slice(1)) {
            expect(chunk.bytes[0]).toBe(0x00);
        }

        const decoded = decodeInputRecording(concat(chunks));
        expect(decoded.stats).toMatchObject({ chunks: chunks.length, missingChunks: 0, truncated: false, dropped: 0 });
        expect(decoded.stats.counts.pointer).toBe(16002);
        expect(decoded.records.filter((r) => r.channel === "chunk").map((r) => (r as { seq: number }).seq)).toEqual(
            chunks.map((_, i) => i),
        );
    });

    it("resyncs after a missing middle chunk and keeps decoding", () => {
        const chunks = recordInChunks();
        const full = decodeInputRecording(concat(chunks));
        const partial = decodeInputRecording(concat([...chunks.slice(0, 1), ...chunks.slice(2)]));

        expect(partial.stats).toMatchObject({ chunks: chunks.length - 1, missingChunks: 1, truncated: false });
        expect(partial.stats.frames).toBe(full.stats.frames);
        expect(partial.records[partial.records.length - 1]).toEqual(full.records[full.records.length - 1]);
        expect(partial.records[partial.records.length - 1]).toMatchObject({ channel: "pointer", kind: "up", pointerId: 1 });
    });
});

describe("buffer overflow", () => {
    it("drops whole records while the buffer is full and reports the count", () => {
        jest.useFakeTimers();
        setViewport(400, 400);
        const chunks: Chunk[] = [];
        const recorder = createRecorder(chunks, { capacity: 1 });
        recorder.start();
        dispatch("pointerdown", pointer("pointerdown", 1, 0, 0));
        const moves = 6000;
        for (let i = 0; i < moves; i++) {
            dispatch("pointermove", pointer("pointermove", 1, i % 2 === 0 ? 100 : 200, 100));
        }

        const dropped = recorder.stats().dropped;
        expect(dropped).toBeGreaterThan(0);
        expect(chunks).toHaveLength(0);

        recorder.flush();
        expect(chunks.length).toBeGreaterThan(0);
        expect(chunks.map((chunk) => chunk.dropped)).toEqual(chunks.map(() => dropped));

        const decoded = decodeInputRecording(concat(chunks));
        expect(decoded.stats.truncated).toBe(false);
        expect(decoded.stats.dropped).toBe(dropped);
        expect(decoded.stats.counts.pointer).toBe(recorder.stats().counts.pointer);
        recorder.stop();
    });
});

describe("pointer moves", () => {
    it("records moves only while pressed and only when the grid position changes", () => {
        setViewport(400, 400);
        const chunks: Chunk[] = [];
        const recorder = createRecorder(chunks);
        recorder.start();

        dispatch("pointermove", pointer("pointermove", 1, 10, 10));
        dispatch("pointerdown", pointer("pointerdown", 1, 100, 100));
        dispatch("pointermove", pointer("pointermove", 1, 100.01, 100.01));
        dispatch("pointermove", pointer("pointermove", 1, 150, 100));
        dispatch("pointerup", pointer("pointerup", 1, 150, 100));
        dispatch("pointermove", pointer("pointermove", 1, 300, 300));
        recorder.stop();

        const kinds = decodeInputRecording(concat(chunks))
            .records.filter((record) => record.channel === "pointer")
            .map((record) => (record as { kind: string }).kind);
        expect(kinds).toEqual(["down", "move", "up"]);
    });
});
