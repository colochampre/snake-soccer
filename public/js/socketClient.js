// @ts-check
// Native WebSocket client with the small subset of the socket.io API the game uses:
// on / off / emit / id. Frames are JSON text: { event, data }.

// KEEP IN SYNC with PROTOCOL_VERSION in shared/protocol.ts (a unit test checks it).
const PROTOCOL_VERSION = 1;

// Close codes where retrying cannot help: policy/size/unsupported (1003, 1008, 1009) and the
// server's own 4002 / 4004 / 4005 (see CLOSE_CODE in shared/protocol.ts)
const NO_RETRY_CODES = new Set([1003, 1008, 1009, 4002, 4004, 4005]);

const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 10000;
// A connection must stay open this long before the backoff resets (avoids a tight loop)
const STABLE_AFTER_MS = 5000;

class SocketClient {
    /** Close codes after which the client gives up instead of reconnecting. */
    static NO_RETRY_CODES = NO_RETRY_CODES;

    /**
     * @param {string} path WebSocket path on this origin, e.g. /ws/room/abc123
     */
    constructor(path) {
        this.path = path;
        /** @type {WebSocket | null} */
        this.ws = null;
        /** @type {Map<string, Set<(data: any) => void>>} */
        this.listeners = new Map();
        /** @type {string[]} */
        this.queue = [];
        /** @type {string | undefined} */
        this._id = undefined;
        this.attempts = 0;
        this.closedByUs = false;
        /** @type {ReturnType<typeof setTimeout> | null} */
        this.retryTimer = null;
        /** @type {ReturnType<typeof setTimeout> | null} */
        this.stableTimer = null;
        this.open();
    }

    /** Player id assigned by the server in `welcome`; undefined until then. */
    get id() {
        return this._id;
    }

    get connected() {
        return this._id !== undefined && this.ws?.readyState === WebSocket.OPEN;
    }

    /**
     * @param {string} event
     * @param {(data: any) => void} fn
     */
    on(event, fn) {
        let set = this.listeners.get(event);
        if (!set) {
            set = new Set();
            this.listeners.set(event, set);
        }
        set.add(fn);
        return this;
    }

    /**
     * Without `fn`, removes every listener of the event (like socket.io).
     * @param {string} event
     * @param {(data: any) => void} [fn]
     */
    off(event, fn) {
        if (!fn) {
            this.listeners.delete(event);
        } else {
            this.listeners.get(event)?.delete(fn);
        }
        return this;
    }

    /**
     * Queued while the socket is not open yet.
     * @param {string} event
     * @param {unknown} [data]
     */
    emit(event, data) {
        const frame = JSON.stringify({ event, data });
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(frame);
        } else {
            this.queue.push(frame);
        }
    }

    close() {
        this.closedByUs = true;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        if (this.stableTimer) clearTimeout(this.stableTimer);
        this.ws?.close(1000);
    }

    /**
     * @param {string} event
     * @param {unknown} data
     */
    dispatch(event, data) {
        // Copy: a handler may call off() while we iterate
        for (const fn of [...(this.listeners.get(event) ?? [])]) {
            try {
                fn(data);
            } catch (e) {
                console.error(`[socket] handler for "${event}" failed:`, e);
            }
        }
    }

    open() {
        const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${scheme}//${location.host}${this.path}?v=${PROTOCOL_VERSION}`);
        this.ws = ws;

        ws.addEventListener('open', () => {
            // Anything emitted while connecting goes out now
            for (const frame of this.queue.splice(0)) ws.send(frame);
        });

        ws.addEventListener('message', (e) => {
            let message;
            try {
                message = JSON.parse(e.data);
            } catch {
                return;
            }
            if (!message || typeof message.event !== 'string') return;

            if (message.event === 'welcome') {
                this._id = message.data?.playerId;
                if (this.stableTimer) clearTimeout(this.stableTimer);
                this.stableTimer = setTimeout(() => { this.attempts = 0; }, STABLE_AFTER_MS);
                this.dispatch('connect', undefined);
                return;
            }
            this.dispatch(message.event, message.data);
        });

        ws.addEventListener('close', (e) => {
            if (this.ws !== ws) return;
            this._id = undefined;
            if (this.stableTimer) clearTimeout(this.stableTimer);
            this.dispatch('disconnect', e.code);
            if (this.closedByUs || NO_RETRY_CODES.has(e.code)) return;
            this.scheduleReconnect();
        });
    }

    scheduleReconnect() {
        const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** this.attempts);
        this.attempts += 1;
        this.retryTimer = setTimeout(() => this.open(), delay);
    }
}
