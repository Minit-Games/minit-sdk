// Format spec: docs/input-recording.md. This function is the reference recorder that the
// Minit app embeds verbatim as an injected script: keep it ES5 and self-contained.
export function createInputRecorder(options) {
    var FORMAT_VERSION = 2;
    var RECORDER_VERSION = 2;
    var CHUNK_MAX_BYTES = 12288;
    var CHUNK_PREFIX_RESERVE = 64;
    var MAX_TEXT_BYTES = 1024;
    var MAX_INTERNED = 1024;
    var MAX_INTERN_BYTES = 16;
    var GRID = 4095;
    var FRAME_TOLERANCE = 100;
    var RATE_WINDOW = 16;
    var RATE_MIN_CLUSTER = 6;
    var RATE_SPREAD = 50;
    var RATE_CHANGE = 25;

    var TAG_CHUNK = 0x00;
    var TAG_SYNC = 0x01;
    var TAG_FRAME = 0x10;
    var TAG_RATE = 0x11;
    var TAG_FRAME_MULTIPLE = 0x80;
    var TAG_POINTER_DOWN = 0x20;
    var TAG_POINTER_MOVE = 0x21;
    var TAG_POINTER_UP = 0x22;
    var TAG_POINTER_CANCEL = 0x23;
    var TAG_POINTER_MOVE_SAME = 0x24;
    var TAG_KEY_DOWN = 0x30;
    var TAG_KEY_UP = 0x31;
    var TAG_BEFORE_INPUT = 0x40;
    var TAG_INPUT = 0x41;
    var TAG_COMPOSITION_START = 0x42;
    var TAG_COMPOSITION_UPDATE = 0x43;
    var TAG_COMPOSITION_END = 0x44;
    var TAG_VIEWPORT = 0x50;
    var TAG_VISIBILITY = 0x60;

    var CH_META = 0;
    var CH_FRAME = 1;
    var CH_POINTER = 2;
    var CH_KEY = 3;
    var CH_TEXT = 4;
    var CH_VIEWPORT = 5;
    var CH_VISIBILITY = 6;

    var opts = options || {};
    var sink = opts.sink;
    var chunkLimit = CHUNK_MAX_BYTES - CHUNK_PREFIX_RESERVE;
    var capacity = Math.max(opts.capacity || 65536, CHUNK_MAX_BYTES);
    var flushIntervalMs = opts.flushIntervalMs || 0;
    var ignoreSelector = opts.ignoreSelector || "";
    var ownFrames = opts.frameSource !== "external";

    var buf = new Uint8Array(capacity);
    var pos = 0;
    var recStart = 0;
    var overflow = false;
    var maxBoundaries = Math.ceil(capacity / 4096) + 2;
    var boundaryPos = new Int32Array(maxBoundaries);
    var boundaryFrame = new Float64Array(maxBoundaries);
    var boundaryTime = new Float64Array(maxBoundaries);
    var boundaryNominal = new Float64Array(maxBoundaries);
    var boundaryIntern = new Int32Array(maxBoundaries);
    var boundaryCount = 0;
    var chunkStart = 0;

    var t0 = 0;
    var frames = 0;
    var clock = 0;
    var lastReal = 0;
    var nominal = 0;
    var recentDeltas = new Float64Array(RATE_WINDOW);
    var recentCount = 0;

    var pendingFrame = 0;
    var lastFrame = 0;
    var lastTime = 0;
    var lastNominal = 0;
    var baseFrame = 0;
    var baseTime = 0;
    var baseNominal = 0;
    var baseIntern = 0;

    var interned = Object.create(null);
    var internCount = 0;
    var staged = [];
    var stagedCount = 0;

    var seq = 0;
    var dropped = 0;
    var reportedDropped = 0;
    var channelCounts = new Uint32Array(8);
    var flushedBytes = 0;
    var flushedBase64Bytes = 0;

    var started = false;
    var recording = false;
    var header = null;
    var rafId = 0;
    var intervalId = 0;
    var flushScheduled = false;
    var listeners = [];

    var viewportWidth = 0;
    var viewportHeight = 0;
    var viewportDpr = 0;
    var viewportOrientation = 0;

    var activePointers = Object.create(null);
    var ignoredPointers = Object.create(null);
    var pointerX = Object.create(null);
    var pointerY = Object.create(null);
    var lastPointerId = -1;

    function u8(value) {
        if (pos < capacity) {
            buf[pos++] = value;
        } else {
            overflow = true;
        }
    }

    function varint(value) {
        while (value >= 128) {
            u8((value % 128) + 128);
            value = Math.floor(value / 128);
        }
        u8(value);
    }

    function zigzag(value) {
        varint(value < 0 ? -2 * value - 1 : 2 * value);
    }

    function u16(value) {
        u8(value & 255);
        u8(value >>> 8);
    }

    function begin(tag) {
        recStart = pos;
        overflow = false;
        stagedCount = 0;
        pendingFrame = frames;
        u8(tag);
        varint(pendingFrame - lastFrame);
    }

    function commit(channel) {
        if (overflow) {
            pos = recStart;
            stagedCount = 0;
            dropped++;
            requestFlush();
            return false;
        }
        if (pos - chunkStart > chunkLimit && recStart > chunkStart && boundaryCount < maxBoundaries) {
            boundaryPos[boundaryCount] = recStart;
            boundaryFrame[boundaryCount] = lastFrame;
            boundaryTime[boundaryCount] = lastTime;
            boundaryNominal[boundaryCount] = lastNominal;
            boundaryIntern[boundaryCount] = internCount;
            boundaryCount++;
            chunkStart = recStart;
        }
        lastFrame = pendingFrame;
        lastTime = clock;
        lastNominal = nominal;
        for (var i = 0; i < stagedCount; i++) {
            interned[staged[i]] = internCount++;
        }
        stagedCount = 0;
        channelCounts[channel]++;
        if (pos >= chunkLimit) {
            requestFlush();
        }
        return true;
    }

    function utf8Length(text) {
        var bytes = 0;
        for (var i = 0; i < text.length; i++) {
            var c = text.charCodeAt(i);
            var size = c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
            if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
                var next = text.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    size = 4;
                }
            }
            if (bytes + size > MAX_TEXT_BYTES) {
                break;
            }
            bytes += size;
            if (size === 4) {
                i++;
            }
        }
        return bytes;
    }

    function utf8Write(text, byteLength) {
        var written = 0;
        for (var i = 0; i < text.length && written < byteLength; i++) {
            var c = text.charCodeAt(i);
            if (c < 0x80) {
                u8(c);
                written += 1;
            } else if (c < 0x800) {
                u8(0xc0 | (c >> 6));
                u8(0x80 | (c & 63));
                written += 2;
            } else {
                if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
                    var next = text.charCodeAt(i + 1);
                    if (next >= 0xdc00 && next <= 0xdfff) {
                        var cp = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
                        u8(0xf0 | (cp >> 18));
                        u8(0x80 | ((cp >> 12) & 63));
                        u8(0x80 | ((cp >> 6) & 63));
                        u8(0x80 | (cp & 63));
                        written += 4;
                        i++;
                        continue;
                    }
                }
                u8(0xe0 | (c >> 12));
                u8(0x80 | ((c >> 6) & 63));
                u8(0x80 | (c & 63));
                written += 3;
            }
        }
    }

    function str(text) {
        if (typeof text !== "string") {
            u8(0);
            return;
        }
        var id = interned[text];
        if (id !== undefined) {
            varint(id + 3);
            return;
        }
        for (var i = 0; i < stagedCount; i++) {
            if (staged[i] === text) {
                varint(internCount + i + 3);
                return;
            }
        }
        var length = utf8Length(text);
        var intern = length <= MAX_INTERN_BYTES && internCount + stagedCount < MAX_INTERNED;
        if (intern) {
            staged[stagedCount++] = text;
        }
        u8(intern ? 2 : 1);
        varint(length);
        utf8Write(text, length);
    }

    function requestFlush() {
        if (flushScheduled) {
            return;
        }
        flushScheduled = true;
        setTimeout(function () {
            flushScheduled = false;
            flush();
        }, 0);
    }

    function toGrid(value, size) {
        var n = size > 0 ? Math.round((value / size) * GRID) : 0;
        return n < 0 ? 0 : n > GRID ? GRID : n;
    }

    function pointerInfo(event) {
        var type = event.pointerType === "mouse" ? 0 : event.pointerType === "pen" ? 1 : event.pointerType === "touch" ? 2 : 3;
        var button = typeof event.button === "number" ? event.button + 1 : 0;
        return type | ((button & 7) << 2) | (event.isPrimary ? 32 : 0);
    }

    function isIgnored(event) {
        if (!ignoreSelector) {
            return false;
        }
        var target = event.target;
        return !!(target && typeof target.closest === "function" && target.closest(ignoreSelector));
    }

    function writePointerAt(tag, event, id) {
        var x = toGrid(event.clientX, viewportWidth);
        var y = toGrid(event.clientY, viewportHeight);
        begin(tag);
        varint(id);
        u16(x);
        u16(y);
        u8(pointerInfo(event));
        if (commit(CH_POINTER)) {
            pointerX[id] = x;
            pointerY[id] = y;
            lastPointerId = id;
        }
    }

    function onPointerDown(event) {
        try {
            var id = event.pointerId >>> 0;
            if (isIgnored(event)) {
                ignoredPointers[id] = true;
                return;
            }
            delete ignoredPointers[id];
            activePointers[id] = true;
            writePointerAt(TAG_POINTER_DOWN, event, id);
        } catch (error) {}
    }

    function onPointerMove(event) {
        try {
            var id = event.pointerId >>> 0;
            if (!activePointers[id] || pointerX[id] === undefined) {
                return;
            }
            var x = toGrid(event.clientX, viewportWidth);
            var y = toGrid(event.clientY, viewportHeight);
            if (x === pointerX[id] && y === pointerY[id]) {
                return;
            }
            var same = id === lastPointerId;
            begin(same ? TAG_POINTER_MOVE_SAME : TAG_POINTER_MOVE);
            if (!same) {
                varint(id);
            }
            zigzag(x - pointerX[id]);
            zigzag(y - pointerY[id]);
            if (commit(CH_POINTER)) {
                pointerX[id] = x;
                pointerY[id] = y;
                lastPointerId = id;
            }
        } catch (error) {}
    }

    function releasePointer(id) {
        delete activePointers[id];
        delete ignoredPointers[id];
        delete pointerX[id];
        delete pointerY[id];
    }

    function onPointerUp(event) {
        try {
            var id = event.pointerId >>> 0;
            if (activePointers[id]) {
                writePointerAt(TAG_POINTER_UP, event, id);
            }
            releasePointer(id);
        } catch (error) {}
    }

    function onPointerCancel(event) {
        try {
            var id = event.pointerId >>> 0;
            if (activePointers[id]) {
                begin(TAG_POINTER_CANCEL);
                varint(id);
                commit(CH_POINTER);
            }
            releasePointer(id);
        } catch (error) {}
    }

    function isEditable(target) {
        var name = target && target.tagName;
        return name === "INPUT" || name === "TEXTAREA" || name === "SELECT" || !!(target && target.isContentEditable);
    }

    function writeKey(tag, event) {
        if (isIgnored(event) && isEditable(event.target)) {
            return;
        }
        begin(tag);
        str(event.code);
        str(event.key);
        u8(
            (event.repeat ? 1 : 0) |
                (event.shiftKey ? 2 : 0) |
                (event.ctrlKey ? 4 : 0) |
                (event.altKey ? 8 : 0) |
                (event.metaKey ? 16 : 0) |
                (event.isComposing ? 32 : 0)
        );
        commit(CH_KEY);
    }

    function onKeyDown(event) {
        try {
            writeKey(TAG_KEY_DOWN, event);
        } catch (error) {}
    }

    function onKeyUp(event) {
        try {
            writeKey(TAG_KEY_UP, event);
        } catch (error) {}
    }

    function writeInput(tag, event) {
        if (isIgnored(event)) {
            return;
        }
        begin(tag);
        str(event.inputType);
        str(event.data);
        commit(CH_TEXT);
    }

    function onBeforeInput(event) {
        try {
            writeInput(TAG_BEFORE_INPUT, event);
        } catch (error) {}
    }

    function onInput(event) {
        try {
            writeInput(TAG_INPUT, event);
        } catch (error) {}
    }

    function writeComposition(tag, event) {
        if (isIgnored(event)) {
            return;
        }
        begin(tag);
        str(event.data);
        commit(CH_TEXT);
    }

    function onCompositionStart(event) {
        try {
            writeComposition(TAG_COMPOSITION_START, event);
        } catch (error) {}
    }

    function onCompositionUpdate(event) {
        try {
            writeComposition(TAG_COMPOSITION_UPDATE, event);
        } catch (error) {}
    }

    function onCompositionEnd(event) {
        try {
            writeComposition(TAG_COMPOSITION_END, event);
        } catch (error) {}
    }

    function readOrientation() {
        var orientation = typeof screen !== "undefined" ? screen.orientation : undefined;
        var angle = orientation && typeof orientation.angle === "number" ? orientation.angle : typeof window.orientation === "number" ? window.orientation : 0;
        return ((Math.round(angle / 90) % 4) + 4) % 4;
    }

    function readViewport() {
        var width = Math.round(window.innerWidth || 0);
        var height = Math.round(window.innerHeight || 0);
        var dpr = Math.round((window.devicePixelRatio || 1) * 100);
        var orientation = readOrientation();
        var changed = width !== viewportWidth || height !== viewportHeight || dpr !== viewportDpr || orientation !== viewportOrientation;
        viewportWidth = width;
        viewportHeight = height;
        viewportDpr = dpr;
        viewportOrientation = orientation;
        return changed;
    }

    function onViewportChange() {
        try {
            if (readViewport()) {
                begin(TAG_VIEWPORT);
                varint(viewportWidth);
                varint(viewportHeight);
                varint(viewportDpr);
                u8(viewportOrientation);
                commit(CH_VIEWPORT);
            }
        } catch (error) {}
    }

    function isHidden() {
        return typeof document !== "undefined" && document.visibilityState === "hidden";
    }

    function onVisibilityChange() {
        try {
            begin(TAG_VISIBILITY);
            u8(isHidden() ? 0 : 1);
            commit(CH_VISIBILITY);
            if (isHidden()) {
                flush();
            }
        } catch (error) {}
    }

    function onPageHide() {
        flush();
    }

    function detectRate(delta) {
        recentDeltas[recentCount % RATE_WINDOW] = delta;
        recentCount++;
        if (recentCount < RATE_WINDOW) {
            return;
        }
        var best = 0;
        for (var i = 0; i < RATE_WINDOW; i++) {
            var candidate = recentDeltas[i];
            if (candidate <= 0 || (best > 0 && candidate >= best)) {
                continue;
            }
            var sum = 0;
            var count = 0;
            for (var j = 0; j < RATE_WINDOW; j++) {
                if (Math.abs(recentDeltas[j] - candidate) <= RATE_SPREAD) {
                    sum += recentDeltas[j];
                    count++;
                }
            }
            if (count >= RATE_MIN_CLUSTER) {
                best = Math.round(sum / count);
            }
        }
        if (best === 0 || Math.abs(best - nominal) <= RATE_CHANGE) {
            return;
        }
        nominal = best;
        begin(TAG_RATE);
        varint(nominal);
        commit(CH_META);
    }

    function frame(time) {
        var real = Math.round((time - t0) * 100);
        if (real < clock) {
            real = clock;
        }
        frames++;
        var delta = real - lastReal;
        lastReal = real;
        var units = nominal > 0 ? Math.round((real - clock) / nominal) : 0;
        var fd = frames - lastFrame;
        if (units === 1 && Math.abs(real - (clock + nominal)) <= FRAME_TOLERANCE) {
            clock += nominal;
        } else if (units >= 2 && units <= 5 && fd <= 16 && Math.abs(real - (clock + units * nominal)) <= FRAME_TOLERANCE) {
            recStart = pos;
            overflow = false;
            stagedCount = 0;
            pendingFrame = frames;
            clock += units * nominal;
            u8(TAG_FRAME_MULTIPLE + ((units - 2) << 4) + (fd - 1));
            commit(CH_FRAME);
        } else {
            var gap = real - clock;
            clock = real;
            begin(TAG_FRAME);
            varint(gap);
            commit(CH_FRAME);
        }
        detectRate(delta);
    }

    function loop(time) {
        if (!recording) {
            return;
        }
        try {
            frame(time);
        } catch (error) {}
        rafId = requestAnimationFrame(loop);
    }

    function pushVarint(bytes, value) {
        while (value >= 128) {
            bytes.push((value % 128) + 128);
            value = Math.floor(value / 128);
        }
        bytes.push(value);
    }

    function buildHeader() {
        var fields = [];
        pushVarint(fields, Date.now());
        pushVarint(fields, viewportWidth);
        pushVarint(fields, viewportHeight);
        pushVarint(fields, viewportDpr);
        fields.push(viewportOrientation);
        fields.push(isHidden() ? 0 : 1);
        var bytes = [0x4d, 0x49, 0x4e, 0x52, FORMAT_VERSION, RECORDER_VERSION];
        pushVarint(bytes, fields.length);
        return bytes.concat(fields);
    }

    function toBase64(bytes) {
        var binary = "";
        for (var i = 0; i < bytes.length; i += 8192) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
        }
        return btoa(binary);
    }

    function emitChunk(start, end, frameAt, timeAt, nominalAt, internAt) {
        var prefix = seq === 0 ? header.slice() : [];
        prefix.push(TAG_CHUNK);
        pushVarint(prefix, seq);
        pushVarint(prefix, dropped);
        pushVarint(prefix, frameAt);
        pushVarint(prefix, timeAt);
        pushVarint(prefix, nominalAt);
        pushVarint(prefix, internAt);
        var bytes = new Uint8Array(prefix.length + end - start);
        bytes.set(prefix);
        bytes.set(buf.subarray(start, end), prefix.length);
        var base64 = toBase64(bytes);
        flushedBytes += bytes.length;
        flushedBase64Bytes += base64.length;
        var chunk = { seq: seq, dropped: dropped, bytes: bytes, base64: base64 };
        seq++;
        if (sink) {
            try {
                sink(chunk);
            } catch (error) {}
        }
    }

    function flush() {
        try {
            if (!started) {
                return;
            }
            if (frames > lastFrame) {
                begin(TAG_SYNC);
                commit(CH_META);
            }
            if (pos === 0 && seq > 0 && dropped === reportedDropped) {
                return;
            }
            var start = 0;
            var frameAt = baseFrame;
            var timeAt = baseTime;
            var nominalAt = baseNominal;
            var internAt = baseIntern;
            for (var i = 0; i < boundaryCount; i++) {
                emitChunk(start, boundaryPos[i], frameAt, timeAt, nominalAt, internAt);
                start = boundaryPos[i];
                frameAt = boundaryFrame[i];
                timeAt = boundaryTime[i];
                nominalAt = boundaryNominal[i];
                internAt = boundaryIntern[i];
            }
            emitChunk(start, pos, frameAt, timeAt, nominalAt, internAt);
            pos = 0;
            boundaryCount = 0;
            chunkStart = 0;
            baseFrame = lastFrame;
            baseTime = lastTime;
            baseNominal = lastNominal;
            baseIntern = internCount;
            reportedDropped = dropped;
        } catch (error) {}
    }

    function listen(target, type, handler) {
        target.addEventListener(type, handler, { capture: true, passive: true });
        listeners.push([target, type, handler]);
    }

    function start() {
        if (recording) {
            return;
        }
        if (!started) {
            started = true;
            t0 = performance.now();
            readViewport();
            header = buildHeader();
        } else {
            onViewportChange();
        }
        recording = true;
        listen(window, "pointerdown", onPointerDown);
        listen(window, "pointermove", onPointerMove);
        listen(window, "pointerup", onPointerUp);
        listen(window, "pointercancel", onPointerCancel);
        listen(window, "keydown", onKeyDown);
        listen(window, "keyup", onKeyUp);
        listen(window, "beforeinput", onBeforeInput);
        listen(window, "input", onInput);
        listen(window, "compositionstart", onCompositionStart);
        listen(window, "compositionupdate", onCompositionUpdate);
        listen(window, "compositionend", onCompositionEnd);
        listen(window, "resize", onViewportChange);
        listen(window, "orientationchange", onViewportChange);
        listen(window, "pagehide", onPageHide);
        if (typeof document !== "undefined") {
            listen(document, "visibilitychange", onVisibilityChange);
        }
        if (ownFrames && typeof requestAnimationFrame === "function") {
            rafId = requestAnimationFrame(loop);
        }
        if (flushIntervalMs > 0) {
            intervalId = setInterval(flush, flushIntervalMs);
        }
    }

    function stop() {
        if (!recording) {
            return;
        }
        recording = false;
        for (var i = 0; i < listeners.length; i++) {
            listeners[i][0].removeEventListener(listeners[i][1], listeners[i][2], true);
        }
        listeners = [];
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
        }
        if (intervalId) {
            clearInterval(intervalId);
            intervalId = 0;
        }
        flush();
    }

    function tick(time) {
        try {
            if (recording) {
                frame(time);
            }
        } catch (error) {}
    }

    function stats() {
        return {
            recording: recording,
            durationMs: clock / 100,
            frames: frames,
            bytes: flushedBytes + pos,
            base64Bytes: flushedBase64Bytes + Math.ceil(pos / 3) * 4,
            dropped: dropped,
            chunks: seq,
            counts: {
                frame: channelCounts[CH_FRAME],
                pointer: channelCounts[CH_POINTER],
                key: channelCounts[CH_KEY],
                text: channelCounts[CH_TEXT],
                viewport: channelCounts[CH_VIEWPORT],
                visibility: channelCounts[CH_VISIBILITY],
            },
        };
    }

    return { start: start, stop: stop, flush: flush, tick: tick, stats: stats };
}
