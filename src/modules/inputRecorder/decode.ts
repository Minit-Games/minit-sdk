export interface RecordingViewport {
    width: number;
    height: number;
    dpr: number;
    orientation: number;
}

export interface RecordingHeader {
    formatVersion: number;
    recorderVersion: number;
    startWallMs: number;
    viewport: RecordingViewport;
    visible: boolean;
}

export type PointerType = "mouse" | "pen" | "touch" | "other";

interface Timed {
    frame: number;
    t: number;
}

export type InputRecord = Timed &
    (
        | { channel: "chunk"; seq: number; dropped: number }
        | { channel: "frame"; dt: number }
        | { channel: "pointer"; kind: "move"; pointerId: number; x: number; y: number }
        | {
              channel: "pointer";
              kind: "down" | "up";
              pointerId: number;
              x: number;
              y: number;
              pointerType: PointerType;
              button: number;
              isPrimary: boolean;
          }
        | { channel: "pointer"; kind: "cancel"; pointerId: number }
        | {
              channel: "key";
              kind: "down" | "up";
              code: string | null;
              key: string | null;
              repeat: boolean;
              shift: boolean;
              ctrl: boolean;
              alt: boolean;
              meta: boolean;
              isComposing: boolean;
          }
        | { channel: "text"; kind: "beforeinput" | "input"; inputType: string | null; data: string | null }
        | { channel: "text"; kind: "compositionstart" | "compositionupdate" | "compositionend"; data: string | null }
        | ({ channel: "viewport" } & RecordingViewport)
        | { channel: "visibility"; visible: boolean }
    );

export type RecordChannel = "frame" | "pointer" | "key" | "text" | "viewport" | "visibility";

export interface RecordingStats {
    durationMs: number;
    frames: number;
    bytes: number;
    bytesPerMin: number;
    counts: Record<RecordChannel, number>;
    dropped: number;
    chunks: number;
    missingChunks: number;
    truncated: boolean;
}

export interface DecodedRecording {
    header: RecordingHeader;
    records: InputRecord[];
    stats: RecordingStats;
}

type Payload = InputRecord extends infer R ? (R extends Timed ? Omit<R, keyof Timed> : never) : never;

const MAGIC = [0x4d, 0x49, 0x4e, 0x52];
const SUPPORTED_FORMAT_VERSION = 2;
const GRID = 4095;
const MAX_FRAMES = 5_000_000;
const POINTER_TYPES: PointerType[] = ["mouse", "pen", "touch", "other"];
const TEXT_KINDS = ["beforeinput", "input", "compositionstart", "compositionupdate", "compositionend"] as const;

class Truncated extends Error {}

class Reader {
    pos = 0;
    constructor(private readonly bytes: Uint8Array) {}

    get done(): boolean {
        return this.pos >= this.bytes.length;
    }

    u8(): number {
        if (this.pos >= this.bytes.length) {
            throw new Truncated();
        }
        return this.bytes[this.pos++];
    }

    u16(): number {
        return this.u8() | (this.u8() << 8);
    }

    varint(): number {
        let value = 0;
        let scale = 1;
        for (;;) {
            const byte = this.u8();
            value += (byte & 127) * scale;
            if (byte < 128) {
                return value;
            }
            scale *= 128;
        }
    }

    zigzag(): number {
        const value = this.varint();
        return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
    }

    take(length: number): Uint8Array {
        if (this.pos + length > this.bytes.length) {
            throw new Truncated();
        }
        const slice = this.bytes.subarray(this.pos, this.pos + length);
        this.pos += length;
        return slice;
    }
}

const utf8 = new TextDecoder();

export function decodeInputRecording(bytes: Uint8Array): DecodedRecording {
    const reader = new Reader(bytes);
    for (const byte of MAGIC) {
        if (reader.u8() !== byte) {
            throw new Error("Not an input recording: bad magic");
        }
    }
    const formatVersion = reader.u8();
    if (formatVersion !== SUPPORTED_FORMAT_VERSION) {
        throw new Error(`Unsupported input recording format version ${formatVersion}`);
    }
    const recorderVersion = reader.u8();
    const fields = new Reader(reader.take(reader.varint()));
    const header: RecordingHeader = {
        formatVersion,
        recorderVersion,
        startWallMs: fields.varint(),
        viewport: { width: fields.varint(), height: fields.varint(), dpr: fields.varint() / 100, orientation: fields.u8() },
        visible: fields.u8() === 1,
    };

    const records: InputRecord[] = [];
    const counts: Record<RecordChannel, number> = { frame: 0, pointer: 0, key: 0, text: 0, viewport: 0, visibility: 0 };
    const interned: string[] = [];
    const pointerX = new Map<number, number>();
    const pointerY = new Map<number, number>();
    let nextIntern = 0;
    let lastPointerId = -1;
    let frame = 0;
    let clock = 0;
    let nominal = 0;
    let dropped = 0;
    let chunks = 0;
    let missingChunks = 0;
    let lastSeq = -1;
    let truncated = false;

    const push = (payload: Payload) => {
        records.push({ frame, t: clock / 100, ...payload } as InputRecord);
        if (payload.channel !== "chunk") {
            counts[payload.channel]++;
        }
    };
    const advanceTo = (target: number) => {
        if (target > MAX_FRAMES) {
            throw new Error(`Input recording frame position ${target} exceeds ${MAX_FRAMES}`);
        }
        while (frame < target) {
            frame++;
            clock += nominal;
            push({ channel: "frame", dt: nominal / 100 });
        }
    };
    const str = (): string | null => {
        const ref = reader.varint();
        if (ref === 0) {
            return null;
        }
        if (ref >= 3) {
            return interned[ref - 3] ?? null;
        }
        const text = utf8.decode(reader.take(reader.varint()));
        if (ref === 2) {
            interned[nextIntern++] = text;
        }
        return text;
    };
    const pointerAt = (pointerId: number, x: number, y: number) => {
        pointerX.set(pointerId, x);
        pointerY.set(pointerId, y);
        lastPointerId = pointerId;
        return { pointerId, x: x / GRID, y: y / GRID };
    };
    const move = (pointerId: number) => {
        const x = (pointerX.get(pointerId) ?? 0) + reader.zigzag();
        const y = (pointerY.get(pointerId) ?? 0) + reader.zigzag();
        return { channel: "pointer" as const, kind: "move" as const, ...pointerAt(pointerId, x, y) };
    };

    while (!reader.done) {
        const recordStart = reader.pos;
        try {
            const tag = reader.u8();
            if (tag === 0x00) {
                const seq = reader.varint();
                dropped = reader.varint();
                const base = reader.varint();
                const baseClock = reader.varint();
                const baseNominal = reader.varint();
                nextIntern = reader.varint();
                if (seq === lastSeq + 1) {
                    advanceTo(base);
                } else {
                    missingChunks += Math.max(0, seq - lastSeq - 1);
                }
                frame = base;
                clock = baseClock;
                nominal = baseNominal;
                lastSeq = seq;
                chunks++;
                push({ channel: "chunk", seq, dropped });
                continue;
            }
            if (tag >= 0x80) {
                const units = ((tag >> 4) & 3) + 2;
                advanceTo(frame + (tag & 15));
                frame++;
                clock += units * nominal;
                push({ channel: "frame", dt: (units * nominal) / 100 });
                continue;
            }
            const position = frame + reader.varint();
            if (tag === 0x01) {
                advanceTo(position);
            } else if (tag === 0x10) {
                const gap = reader.varint();
                advanceTo(position - 1);
                frame = position;
                clock += gap;
                push({ channel: "frame", dt: gap / 100 });
            } else if (tag === 0x11) {
                const rate = reader.varint();
                advanceTo(position);
                nominal = rate;
            } else {
                const event = decodeEvent(tag, reader, str, pointerAt, move, lastPointerId);
                advanceTo(position);
                push(event);
            }
        } catch (error) {
            if (error instanceof Truncated) {
                reader.pos = recordStart;
                truncated = true;
                break;
            }
            throw error;
        }
    }

    const durationMs = clock / 100;
    return {
        header,
        records,
        stats: {
            durationMs,
            frames: frame,
            bytes: reader.pos,
            bytesPerMin: durationMs > 0 ? Math.round((reader.pos / durationMs) * 60000) : 0,
            counts,
            dropped,
            chunks,
            missingChunks,
            truncated,
        },
    };
}

function decodeEvent(
    tag: number,
    reader: Reader,
    str: () => string | null,
    pointerAt: (pointerId: number, x: number, y: number) => { pointerId: number; x: number; y: number },
    move: (pointerId: number) => Payload,
    lastPointerId: number,
): Payload {
    switch (tag) {
        case 0x20:
        case 0x22: {
            const pointerId = reader.varint();
            const x = reader.u16();
            const y = reader.u16();
            const info = reader.u8();
            return {
                channel: "pointer",
                kind: tag === 0x20 ? "down" : "up",
                ...pointerAt(pointerId, x, y),
                pointerType: POINTER_TYPES[info & 3],
                button: ((info >> 2) & 7) - 1,
                isPrimary: (info & 32) !== 0,
            };
        }
        case 0x21:
            return move(reader.varint());
        case 0x24:
            return move(lastPointerId);
        case 0x23:
            return { channel: "pointer", kind: "cancel", pointerId: reader.varint() };
        case 0x30:
        case 0x31: {
            const code = str();
            const key = str();
            const flags = reader.u8();
            return {
                channel: "key",
                kind: tag === 0x30 ? "down" : "up",
                code,
                key,
                repeat: (flags & 1) !== 0,
                shift: (flags & 2) !== 0,
                ctrl: (flags & 4) !== 0,
                alt: (flags & 8) !== 0,
                meta: (flags & 16) !== 0,
                isComposing: (flags & 32) !== 0,
            };
        }
        case 0x40:
        case 0x41: {
            const inputType = str();
            return { channel: "text", kind: tag === 0x40 ? "beforeinput" : "input", inputType, data: str() };
        }
        case 0x42:
        case 0x43:
        case 0x44:
            return { channel: "text", kind: TEXT_KINDS[tag - 0x40] as "compositionstart", data: str() };
        case 0x50:
            return {
                channel: "viewport",
                width: reader.varint(),
                height: reader.varint(),
                dpr: reader.varint() / 100,
                orientation: reader.u8(),
            };
        case 0x60:
            return { channel: "visibility", visible: reader.u8() === 1 };
        default:
            throw new Error(`Unknown input recording tag 0x${tag.toString(16)} at a record boundary`);
    }
}
