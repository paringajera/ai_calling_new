/**
 * auth/session.js
 * Minimal session-cookie auth for the control panel — a single fixed admin
 * login (ADMIN_USERNAME/ADMIN_PASSWORD in .env), opaque server-side session
 * tokens (no JWT/signing needed since they're never decoded, just looked up),
 * and basic per-IP lockout against brute-forcing the fixed password.
 */
const crypto = require('crypto');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;

const sessions = new Map(); // token -> expiresAt
const failedAttempts = new Map(); // ip -> { count, lockedUntil }

function createSession() {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + SESSION_TTL_MS);
    return token;
}

function isValidSession(token) {
    if (!token) return false;
    const expiresAt = sessions.get(token);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
        sessions.delete(token);
        return false;
    }
    return true;
}

function destroySession(token) {
    if (token) sessions.delete(token);
}

function isLockedOut(ip) {
    const entry = failedAttempts.get(ip);
    if (!entry || !entry.lockedUntil) return false;
    if (Date.now() >= entry.lockedUntil) {
        failedAttempts.delete(ip);
        return false;
    }
    return true;
}

function recordFailedAttempt(ip) {
    const entry = failedAttempts.get(ip) || { count: 0, lockedUntil: null };
    entry.count++;
    if (entry.count >= MAX_FAILED_ATTEMPTS) {
        entry.lockedUntil = Date.now() + LOCKOUT_MS;
        entry.count = 0;
    }
    failedAttempts.set(ip, entry);
}

function clearFailedAttempts(ip) {
    failedAttempts.delete(ip);
}

// Fixed-length-independent comparison so a mismatched password can't be
// timed character-by-character; length itself is allowed to leak (fine, the
// fixed credentials aren't secret-length-sensitive here).
function safeEqual(a, b) {
    const bufA = Buffer.from(String(a ?? ''));
    const bufB = Buffer.from(String(b ?? ''));
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function checkCredentials(username, password) {
    const validUser = process.env.ADMIN_USERNAME || 'Admin';
    const validPass = process.env.ADMIN_PASSWORD || 'Admin@1020';
    return safeEqual(username, validUser) && safeEqual(password, validPass);
}

function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader) return cookies;
    cookieHeader.split(';').forEach(pair => {
        const idx = pair.indexOf('=');
        if (idx === -1) return;
        const key = pair.slice(0, idx).trim();
        const value = pair.slice(idx + 1).trim();
        cookies[key] = decodeURIComponent(value);
    });
    return cookies;
}

module.exports = {
    SESSION_TTL_MS,
    createSession,
    isValidSession,
    destroySession,
    isLockedOut,
    recordFailedAttempt,
    clearFailedAttempts,
    checkCredentials,
    parseCookies
};
