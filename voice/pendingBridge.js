/**
 * voice/pendingBridge.js
 * Matches an outbound click-to-call CS leg (when its Smartflo WSS stream
 * starts) back to the waiting customer WebSocket stream so both streams can
 * be bridged in real time.
 */

const TTL_MS = 2 * 60 * 1000;

// Map<normalizedNumber, Array<{ customerStreamSid, customerCallSid, destination, createdAt, expiresAt }>>
const pendingByNumber = new Map();

function normalize(number) {
    return String(number || '').replace(/\D/g, '').slice(-10);
}

function purgeExpired() {
    const now = Date.now();
    for (const [key, list] of pendingByNumber.entries()) {
        const active = list.filter(entry => now <= entry.expiresAt);
        if (active.length > 0) {
            pendingByNumber.set(key, active);
        } else {
            pendingByNumber.delete(key);
        }
    }
}

/**
 * Register a customer stream waiting to be bridged with `destination`.
 * @param {Object} opts
 * @param {string} opts.destination
 * @param {string} opts.customerStreamSid
 * @param {string} opts.customerCallSid
 */
function add({ destination, customerStreamSid, customerCallSid }) {
    purgeExpired();
    const key = normalize(destination);
    if (!key) return;

    const list = pendingByNumber.get(key) || [];
    // Replace any stale entry for the same customer stream
    const filtered = list.filter(item => item.customerStreamSid !== customerStreamSid);
    filtered.push({
        customerStreamSid,
        customerCallSid,
        destination: String(destination).trim(),
        createdAt: Date.now(),
        expiresAt: Date.now() + TTL_MS
    });
    pendingByNumber.set(key, filtered);
}

/**
 * Look up and consume (FIFO) a pending bridge entry matching `number`.
 * Skips entries belonging to `currentStreamSid` itself.
 * @param {string} number
 * @param {string} currentStreamSid
 * @returns {Object|null}
 */
function take(number, currentStreamSid) {
    purgeExpired();
    const key = normalize(number);
    if (!key) return null;

    const list = pendingByNumber.get(key);
    if (!list || list.length === 0) return null;

    const idx = list.findIndex(item => item.customerStreamSid !== currentStreamSid);
    if (idx === -1) return null;

    const [entry] = list.splice(idx, 1);
    if (list.length === 0) {
        pendingByNumber.delete(key);
    } else {
        pendingByNumber.set(key, list);
    }
    return entry;
}

/**
 * Remove any pending bridge entry owned by `customerStreamSid` (e.g. if the
 * customer hangs up before CS answers, or if clickToCall fails).
 * @param {string} customerStreamSid
 */
function removeByCustomerStream(customerStreamSid) {
    if (!customerStreamSid) return;
    for (const [key, list] of pendingByNumber.entries()) {
        const filtered = list.filter(item => item.customerStreamSid !== customerStreamSid);
        if (filtered.length > 0) {
            pendingByNumber.set(key, filtered);
        } else {
            pendingByNumber.delete(key);
        }
    }
}

module.exports = {
    add,
    take,
    removeByCustomerStream
};
