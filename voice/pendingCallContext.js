/**
 * voice/pendingCallContext.js
 * Correlates a click-to-call trigger with the telephony WSS 'start' event it
 * causes moments later. click-to-call knows the customer_number and any
 * extra per-call context up front, but the WSS stream that actually builds
 * the CallSession only learns the from/to numbers once the call connects —
 * this bridges the gap, keyed by phone number since that's the only thing
 * both sides share.
 */
const TTL_MS = 10 * 60 * 1000; // generous — covers ring + answer time before the WSS stream starts

const pending = new Map(); // last-10-digits -> { context, expiresAt }

// Compares by the last 10 digits so it doesn't matter whether a number shows
// up with a country code, a leading 0, or a "+" on one side and not the other.
function normalize(number) {
    return String(number || '').replace(/\D/g, '').slice(-10);
}

function set(number, context) {
    const key = normalize(number);
    if (!key) return;
    pending.set(key, { context, expiresAt: Date.now() + TTL_MS });
}

// Looks up and consumes (one-time use) any pending context for a number.
function take(number) {
    const key = normalize(number);
    if (!key) return null;
    const entry = pending.get(key);
    if (!entry) return null;
    pending.delete(key);
    return Date.now() > entry.expiresAt ? null : entry.context;
}

module.exports = { set, take };
