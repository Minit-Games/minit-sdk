import { decodeInputRecording } from "./inputRecorder/decode.js";
import type { InputRecord } from "./inputRecorder/decode.js";
import { DEV_UI_ATTRIBUTE } from "./inputRecording.js";
import { INPUT_REPLAY_PARAM, loadRecordingForReplay } from "./inputReplayStorage.js";

type PointerRecord = Extract<InputRecord, { channel: "pointer" }>;
type KeyRecord = Extract<InputRecord, { channel: "key" }>;

interface ReplayFrame {
    t: number;
    events: InputRecord[];
}

interface PointerState {
    type: string;
    downTarget: Element;
    buttons: number;
    isPrimary: boolean;
    suppressMouse: boolean;
    suppressClick: boolean;
    x: number;
    y: number;
    trail: number[];
}

const OVERLAY_ID = "minit-input-replay";
const ACCENT = "#F2790F";
const SURFACE = "rgba(23, 31, 51, 0.92)";
const INK = "#EAEEF7";
const FONT = "Lato, system-ui, -apple-system, 'Segoe UI', sans-serif";
const Z_INDEX = "2147483646";
const NOTE_MS = 2500;
const TRAIL_POINTS = 12;
const KEY_LABEL_COUNT = 6;
const BLOCKED_EVENTS = [
    "pointerdown",
    "pointermove",
    "pointerup",
    "pointercancel",
    "mousedown",
    "mousemove",
    "mouseup",
    "click",
    "dblclick",
    "contextmenu",
    "touchstart",
    "touchmove",
    "touchend",
    "touchcancel",
    "wheel",
    "keydown",
    "keyup",
    "keypress",
] as const;
const BUTTON_BITS = [1, 4, 2, 8, 16];
const KEY_CODES: Record<string, number> = {
    Backspace: 8,
    Tab: 9,
    Enter: 13,
    Shift: 16,
    Control: 17,
    Alt: 18,
    Escape: 27,
    " ": 32,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    Delete: 46,
};

let active = false;
const captured = new Map<number, Element>();

export function startInputReplay(): void {
    if (active || typeof document === "undefined") {
        return;
    }
    active = true;
    let frames: ReplayFrame[] = [];
    let problem = "No recording stored. Use the Input tab's Replay button first.";
    try {
        const bytes = loadRecordingForReplay();
        frames = bytes ? toFrames(decodeInputRecording(bytes).records) : [];
    } catch (error) {
        problem = `Could not read the stored recording: ${error instanceof Error ? error.message : String(error)}`;
    }
    const run = () => replay(frames, problem);
    if (document.body) {
        run();
    } else {
        document.addEventListener("DOMContentLoaded", run, { once: true });
    }
}

function toFrames(records: InputRecord[]): ReplayFrame[] {
    const frames: ReplayFrame[] = [];
    let pending: InputRecord[] = [];
    for (const record of records) {
        if (record.channel === "frame") {
            frames.push({ t: record.t, events: pending });
            pending = [];
        } else if (record.channel === "pointer" || record.channel === "key") {
            pending.push(record);
        }
    }
    if (pending.length > 0) {
        frames.push({ t: pending[pending.length - 1].t, events: pending });
    }
    return frames;
}

function replay(frames: ReplayFrame[], problem: string): void {
    const ui = createOverlay(frames.length > 0 ? frames[frames.length - 1].t : 0);
    blockRealInput(ui.overlay, ui.showNote);
    if (frames.length === 0) {
        ui.finish(problem);
        return;
    }

    const restoreCapture = patchPointerCapture();
    const pointers = new Map<number, PointerState>();
    const keys: string[] = [];
    const nativeRequest = window.requestAnimationFrame.bind(window);
    const nativeCancel = window.cancelAnimationFrame.bind(window);
    let queue = new Map<number, FrameRequestCallback>();
    let running = new Map<number, FrameRequestCallback>();
    let nextId = 1_000_000_000;
    window.requestAnimationFrame = (callback) => {
        const id = nextId++;
        queue.set(id, callback);
        return id;
    };
    window.cancelAnimationFrame = (id) => {
        if (!queue.delete(id) && !running.delete(id)) {
            nativeCancel(id);
        }
    };

    let index = 0;
    let origin = 0;
    let stopped = false;
    const restore = () => {
        window.requestAnimationFrame = nativeRequest;
        window.cancelAnimationFrame = nativeCancel;
        for (const callback of queue.values()) {
            nativeRequest(callback);
        }
        queue.clear();
        restoreCapture();
    };
    ui.onStop(() => {
        stopped = true;
    });

    const drive = (now: number) => {
        if (stopped || index >= frames.length) {
            restore();
            ui.finish(stopped ? "Replay stopped." : "Replay finished.");
            return;
        }
        const frame = frames[index++];
        if (index === 1) {
            origin = now - frame.t;
        }
        for (const event of frame.events) {
            try {
                if (event.channel === "pointer") {
                    replayPointer(event, pointers);
                } else if (event.channel === "key") {
                    replayKey(event, keys);
                }
            } catch (error) {
                setTimeout(() => {
                    throw error;
                });
            }
        }
        running = queue;
        queue = new Map();
        const timestamp = origin + frame.t;
        for (const [id, callback] of running) {
            running.delete(id);
            try {
                callback(timestamp);
            } catch (error) {
                setTimeout(() => {
                    throw error;
                });
            }
        }
        ui.draw(frame.t, pointers, keys);
        nativeRequest(drive);
    };
    nativeRequest(drive);
}

function hitTest(x: number, y: number): Element {
    for (const element of document.elementsFromPoint(x, y)) {
        if (!element.closest(`[${DEV_UI_ATTRIBUTE}]`)) {
            return element;
        }
    }
    return document.body;
}

function replayPointer(record: PointerRecord, pointers: Map<number, PointerState>): void {
    let state = pointers.get(record.pointerId);
    if (record.kind === "cancel") {
        if (state) {
            firePointer("pointercancel", captured.get(record.pointerId) ?? state.downTarget, record.pointerId, state, -1, state.isPrimary);
            if (state.type === "touch") {
                fireTouch("touchcancel", state.downTarget, record.pointerId, state, pointers, true);
            }
            pointers.delete(record.pointerId);
            captured.delete(record.pointerId);
        }
        return;
    }
    const x = record.x * window.innerWidth;
    const y = record.y * window.innerHeight;

    if (record.kind === "down") {
        const target = hitTest(x, y);
        const isPrimary = record.isPrimary ?? true;
        state = {
            type: record.pointerType ?? "mouse",
            downTarget: target,
            buttons: 0,
            isPrimary,
            suppressMouse: false,
            suppressClick: false,
            x,
            y,
            trail: [x, y],
        };
        pointers.set(record.pointerId, state);
        state.buttons |= BUTTON_BITS[record.button ?? 0] ?? 0;
        if (!firePointer("pointerdown", target, record.pointerId, state, record.button ?? 0, isPrimary)) {
            state.suppressMouse = true;
        }
        if (state.type === "touch") {
            if (!fireTouch("touchstart", target, record.pointerId, state, pointers, false)) {
                state.suppressMouse = true;
                state.suppressClick = true;
            }
        } else if (isPrimary && !state.suppressMouse) {
            fireMouse("mousedown", target, x, y, record.button ?? 0, state.buttons);
        }
        return;
    }

    const hover = !state;
    if (!state) {
        state = {
            type: "mouse",
            downTarget: document.body,
            buttons: 0,
            isPrimary: true,
            suppressMouse: false,
            suppressClick: false,
            x,
            y,
            trail: [],
        };
    }
    state.x = x;
    state.y = y;
    state.trail.push(x, y);
    if (state.trail.length > TRAIL_POINTS * 2) {
        state.trail.splice(0, 2);
    }
    const target = captured.get(record.pointerId) ?? (state.type === "touch" && !hover ? state.downTarget : hitTest(x, y));

    if (record.kind === "move") {
        firePointer("pointermove", target, record.pointerId, state, -1, state.isPrimary);
        if (state.type === "touch" && !hover) {
            fireTouch("touchmove", state.downTarget, record.pointerId, state, pointers, false);
        } else if (state.type !== "touch" && !state.suppressMouse) {
            fireMouse("mousemove", target, x, y, 0, state.buttons);
        }
        return;
    }

    const button = record.button ?? 0;
    state.buttons &= ~(BUTTON_BITS[button] ?? 0);
    const isPrimary = record.isPrimary ?? true;
    firePointer("pointerup", target, record.pointerId, state, button, isPrimary);
    pointers.delete(record.pointerId);
    captured.delete(record.pointerId);
    if (state.type === "touch") {
        if (!fireTouch("touchend", state.downTarget, record.pointerId, state, pointers, true)) {
            state.suppressMouse = true;
            state.suppressClick = true;
        }
        if (isPrimary && !state.suppressMouse) {
            fireMouse("mousemove", target, x, y, 0, 0);
            fireMouse("mousedown", target, x, y, 0, 1);
            fireMouse("mouseup", target, x, y, 0, 0);
        }
    } else if (isPrimary && !state.suppressMouse) {
        fireMouse("mouseup", target, x, y, button, state.buttons);
    }
    const hitNow = hitTest(x, y);
    if (isPrimary && button === 0 && !state.suppressClick && (state.downTarget === hitNow || state.downTarget.contains(hitNow))) {
        fireMouse("click", state.downTarget === hitNow ? hitNow : state.downTarget, x, y, 0, 0);
    }
}

function firePointer(
    type: string,
    target: Element,
    pointerId: number,
    state: PointerState,
    button: number,
    isPrimary: boolean,
): boolean {
    return target.dispatchEvent(
        new PointerEvent(type, {
            bubbles: true,
            cancelable: type !== "pointercancel",
            composed: true,
            pointerId,
            pointerType: state.type,
            isPrimary,
            clientX: state.x,
            clientY: state.y,
            screenX: state.x,
            screenY: state.y,
            button,
            buttons: state.buttons,
            pressure: state.buttons ? 0.5 : 0,
            width: 1,
            height: 1,
            view: window,
        }),
    );
}

function fireMouse(type: string, target: Element, x: number, y: number, button: number, buttons: number): boolean {
    return target.dispatchEvent(
        new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: x,
            clientY: y,
            screenX: x,
            screenY: y,
            button,
            buttons,
            detail: type === "click" ? 1 : 0,
            view: window,
        }),
    );
}

function fireTouch(
    type: string,
    target: Element,
    pointerId: number,
    state: PointerState,
    pointers: Map<number, PointerState>,
    ended: boolean,
): boolean {
    if (typeof Touch === "undefined" || typeof TouchEvent === "undefined") {
        return true;
    }
    const touch = (id: number, pointer: PointerState) =>
        new Touch({
            identifier: id,
            target: pointer.downTarget,
            clientX: pointer.x,
            clientY: pointer.y,
            pageX: pointer.x + window.scrollX,
            pageY: pointer.y + window.scrollY,
            screenX: pointer.x,
            screenY: pointer.y,
        });
    const touches: Touch[] = [];
    for (const [id, pointer] of pointers) {
        if (pointer.type === "touch" && !(ended && id === pointerId)) {
            touches.push(touch(id, pointer));
        }
    }
    const changed = touch(pointerId, state);
    return target.dispatchEvent(
        new TouchEvent(type, {
            bubbles: true,
            cancelable: type !== "touchcancel",
            composed: true,
            touches,
            targetTouches: touches.filter((item) => item.target === target),
            changedTouches: [changed],
            view: window,
        }),
    );
}

function replayKey(record: KeyRecord, keys: string[]): void {
    const target = document.activeElement ?? document.body;
    const event = new KeyboardEvent(record.kind === "down" ? "keydown" : "keyup", {
        bubbles: true,
        cancelable: true,
        composed: true,
        key: record.key ?? "",
        code: record.code ?? "",
        repeat: record.repeat,
        shiftKey: record.shift,
        ctrlKey: record.ctrl,
        altKey: record.alt,
        metaKey: record.meta,
        isComposing: record.isComposing,
        view: window,
    });
    const keyCode = legacyKeyCode(record.code, record.key);
    Object.defineProperty(event, "keyCode", { value: keyCode });
    Object.defineProperty(event, "which", { value: keyCode });
    target.dispatchEvent(event);
    if (record.kind === "down" && !record.repeat) {
        keys.push(record.key === " " ? "Space" : (record.key ?? record.code ?? "?"));
        if (keys.length > KEY_LABEL_COUNT) {
            keys.shift();
        }
    }
}

function legacyKeyCode(code: string | null, key: string | null): number {
    if (key && /^[a-z]$/i.test(key)) {
        return key.toUpperCase().charCodeAt(0);
    }
    const digit = code ? /^Digit(\d)$/.exec(code) : null;
    if (digit) {
        return digit[1].charCodeAt(0);
    }
    return (key && KEY_CODES[key]) || 0;
}

function patchPointerCapture(): () => void {
    const proto = Element.prototype;
    const original = {
        set: proto.setPointerCapture,
        release: proto.releasePointerCapture,
        has: proto.hasPointerCapture,
    };
    const isDevUi = (element: Element) => element.closest(`[${DEV_UI_ATTRIBUTE}]`) !== null;
    proto.setPointerCapture = function (this: Element, pointerId: number) {
        if (isDevUi(this)) {
            return original.set.call(this, pointerId);
        }
        captured.set(pointerId, this);
    };
    proto.releasePointerCapture = function (this: Element, pointerId: number) {
        if (isDevUi(this)) {
            return original.release.call(this, pointerId);
        }
        if (captured.get(pointerId) === this) {
            captured.delete(pointerId);
        }
    };
    proto.hasPointerCapture = function (this: Element, pointerId: number) {
        if (isDevUi(this)) {
            return original.has.call(this, pointerId);
        }
        return captured.get(pointerId) === this;
    };
    return () => {
        proto.setPointerCapture = original.set;
        proto.releasePointerCapture = original.release;
        proto.hasPointerCapture = original.has;
        captured.clear();
    };
}

function blockRealInput(overlay: HTMLElement, showNote: () => void): void {
    const block = (event: Event) => {
        if (!event.isTrusted) {
            return;
        }
        const target = event.target;
        if (target instanceof Element && target.closest(`[${DEV_UI_ATTRIBUTE}]`) && !overlay.contains(target)) {
            return;
        }
        if (target instanceof Element && target.closest("[data-replay-control]")) {
            return;
        }
        event.stopImmediatePropagation();
        if (event.cancelable) {
            event.preventDefault();
        }
        if (event.type === "pointerdown" || event.type === "keydown") {
            showNote();
        }
    };
    for (const type of BLOCKED_EVENTS) {
        window.addEventListener(type, block, { capture: true, passive: false });
    }
}

interface OverlayUi {
    overlay: HTMLElement;
    showNote: () => void;
    onStop: (handler: () => void) => void;
    draw: (time: number, pointers: Map<number, PointerState>, keys: string[]) => void;
    finish: (message: string) => void;
}

function createOverlay(durationMs: number): OverlayUi {
    const overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.setAttribute(DEV_UI_ATTRIBUTE, "");
    Object.assign(overlay.style, {
        position: "fixed",
        inset: "0",
        zIndex: Z_INDEX,
        cursor: "not-allowed",
        touchAction: "none",
        fontFamily: FONT,
        color: INK,
    });

    const glow = document.createElement("div");
    Object.assign(glow.style, {
        position: "absolute",
        inset: "0",
        pointerEvents: "none",
        boxShadow: `inset 0 0 0 3px ${ACCENT}, inset 0 0 28px 6px rgba(242, 121, 15, 0.55)`,
    });
    glow.animate?.([{ opacity: 1 }, { opacity: 0.45 }, { opacity: 1 }], { duration: 1800, iterations: Infinity, easing: "ease-in-out" });

    const canvas = document.createElement("canvas");
    Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none" });
    const context = canvas.getContext("2d");

    const badge = document.createElement("div");
    Object.assign(badge.style, {
        position: "absolute",
        top: "12px",
        left: "50%",
        transform: "translateX(-50%)",
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "6px 8px 6px 14px",
        borderRadius: "999px",
        background: SURFACE,
        border: `1px solid ${ACCENT}`,
        font: `700 12px/1.4 ${FONT}`,
        whiteSpace: "nowrap",
    });
    const dot = document.createElement("span");
    Object.assign(dot.style, { width: "8px", height: "8px", borderRadius: "50%", background: ACCENT });
    const label = document.createElement("span");
    label.dataset.replayStatus = "";
    const action = document.createElement("button");
    action.type = "button";
    action.dataset.replayControl = "";
    action.textContent = "Stop";
    Object.assign(action.style, {
        padding: "3px 12px",
        borderRadius: "999px",
        border: "none",
        background: ACCENT,
        color: "#FFFFFF",
        font: `700 11px/1.4 ${FONT}`,
        cursor: "pointer",
    });
    badge.append(dot, label, action);

    const note = document.createElement("div");
    note.dataset.replayNote = "";
    note.textContent = "This is a replay of a recorded session. Your input is blocked until it ends.";
    Object.assign(note.style, {
        position: "absolute",
        left: "50%",
        top: "50%",
        transform: "translate(-50%, -50%)",
        maxWidth: "min(320px, 80vw)",
        padding: "12px 16px",
        borderRadius: "12px",
        background: SURFACE,
        border: `1px solid ${ACCENT}`,
        font: `700 13px/1.5 ${FONT}`,
        textAlign: "center",
        display: "none",
        pointerEvents: "none",
    });

    const keyStrip = document.createElement("div");
    Object.assign(keyStrip.style, {
        position: "absolute",
        bottom: "16px",
        left: "50%",
        transform: "translateX(-50%)",
        display: "flex",
        gap: "6px",
        pointerEvents: "none",
    });

    overlay.append(glow, canvas, badge, note, keyStrip);
    document.body.append(overlay);

    const total = formatTime(durationMs);
    label.textContent = `Replay 0:00 / ${total}`;
    let stopHandler = () => {};
    let finished = false;
    action.onclick = () => {
        if (finished) {
            exitReplay();
        } else {
            stopHandler();
        }
    };

    let noteTimer: ReturnType<typeof setTimeout> | undefined;
    const showNote = () => {
        note.style.display = "block";
        clearTimeout(noteTimer);
        if (!finished) {
            noteTimer = setTimeout(() => (note.style.display = "none"), NOTE_MS);
        }
    };

    let renderedKeys = "";
    const draw = (time: number, pointers: Map<number, PointerState>, keys: string[]) => {
        label.textContent = `Replay ${formatTime(time)} / ${total}`;
        const ratio = window.devicePixelRatio || 1;
        const width = Math.round(window.innerWidth * ratio);
        const height = Math.round(window.innerHeight * ratio);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        if (context) {
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            context.clearRect(0, 0, window.innerWidth, window.innerHeight);
            for (const pointer of pointers.values()) {
                drawPointer(context, pointer);
            }
        }
        const joined = keys.join("\u0000");
        if (joined !== renderedKeys) {
            renderedKeys = joined;
            keyStrip.replaceChildren(...keys.map(renderKey));
        }
    };

    const finish = (message: string) => {
        finished = true;
        dot.style.background = "#97A2BD";
        glow.getAnimations?.().forEach((animation) => animation.cancel());
        glow.style.opacity = "0.4";
        label.textContent = message;
        action.textContent = "Exit replay";
        note.textContent = `${message} Exit to play again.`;
        context?.clearRect(0, 0, canvas.width, canvas.height);
    };

    return { overlay, showNote, onStop: (handler) => (stopHandler = handler), draw, finish };
}

function drawPointer(context: CanvasRenderingContext2D, pointer: PointerState): void {
    const trail = pointer.trail;
    if (trail.length >= 4) {
        context.beginPath();
        context.moveTo(trail[0], trail[1]);
        for (let i = 2; i < trail.length; i += 2) {
            context.lineTo(trail[i], trail[i + 1]);
        }
        context.strokeStyle = "rgba(242, 121, 15, 0.6)";
        context.lineWidth = 3;
        context.lineCap = "round";
        context.lineJoin = "round";
        context.stroke();
    }
    context.beginPath();
    context.arc(pointer.x, pointer.y, pointer.buttons ? 14 : 8, 0, Math.PI * 2);
    context.fillStyle = pointer.buttons ? "rgba(242, 121, 15, 0.45)" : "rgba(234, 238, 247, 0.35)";
    context.fill();
    context.lineWidth = 2;
    context.strokeStyle = pointer.buttons ? ACCENT : INK;
    context.stroke();
}

function renderKey(key: string): HTMLElement {
    const element = document.createElement("span");
    element.textContent = key;
    Object.assign(element.style, {
        padding: "4px 10px",
        borderRadius: "8px",
        background: SURFACE,
        border: "1px solid #283252",
        font: `700 12px/1.4 ${FONT}`,
    });
    return element;
}

function formatTime(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function exitReplay(): void {
    const url = new URL(window.location.href);
    url.searchParams.delete(INPUT_REPLAY_PARAM);
    window.location.href = url.toString();
}
