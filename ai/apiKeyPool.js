/**
 * ai/apiKeyPool.js
 * Lightweight API key pool supporting multiple keys per provider in .env:
 *   1. Comma-separated:   GROQ_API_KEY=key1,key2,key3
 *   2. Plural variable:   GROQ_API_KEYS=key1,key2,key3
 *   3. Numbered entries:  GROQ_API_KEY_1=key1
 *                         GROQ_API_KEY_2=key2
 *
 * Keys are picked uniformly at random on every request (zero extra delay on
 * the happy path). When a key returns HTTP 429 (rate limit), 402 (quota), or
 * 401/403 (auth), it is placed on a short cooldown and the request immediately
 * retries with a different healthy key so live calls do not drop.
 */

const RETRYABLE_STATUS_CODES = new Set([401, 402, 403, 429]);
const DEFAULT_COOLDOWN_MS = {
    429: 60 * 1000,       // rate limit — 60s (overridden by Retry-After header if present)
    402: 10 * 60 * 1000,  // credits/quota exhausted — 10m
    401: 10 * 60 * 1000,  // invalid/revoked key — 10m
    403: 10 * 60 * 1000   // forbidden/blocked key — 10m
};
const MAX_ATTEMPTS = 4;

// Cache parsed key lists keyed by env signature so hot paths avoid rescanning process.env.
const poolCache = new Map();
// key -> timestamp (ms) until which the key is in cooldown
const cooldownMap = new Map();

function splitKeys(raw) {
    if (!raw || typeof raw !== 'string') return [];
    return raw
        .split(/[\s,;]+/)
        .map(s => s.trim())
        .filter(Boolean);
}

function getKeys(envName) {
    const primary = process.env[envName] || '';
    const plural = process.env[`${envName}S`] || '';

    const numberedPrefix = `${envName}_`;
    const numberedEntries = [];
    for (const k of Object.keys(process.env)) {
        if (!k.startsWith(numberedPrefix)) continue;
        const suffix = k.slice(numberedPrefix.length);
        if (/^\d+$/.test(suffix) && process.env[k]) {
            numberedEntries.push([Number(suffix), process.env[k]]);
        }
    }
    numberedEntries.sort((a, b) => a[0] - b[0]);

    const signature = `${primary}|${plural}|${numberedEntries.map(([n, v]) => `${n}=${v}`).join('|')}`;
    const cached = poolCache.get(envName);
    if (cached && cached.signature === signature) {
        return cached.keys;
    }

    const seen = new Set();
    const keys = [];
    const addList = (list) => {
        for (const item of list) {
            if (!seen.has(item)) {
                seen.add(item);
                keys.push(item);
            }
        }
    };

    addList(splitKeys(primary));
    addList(splitKeys(plural));
    for (const [, val] of numberedEntries) {
        addList(splitKeys(val));
    }

    poolCache.set(envName, { signature, keys });
    return keys;
}

function hasAnyKey(envName) {
    return getKeys(envName).length > 0;
}

function maskKey(key) {
    const s = String(key || '');
    if (s.length <= 6) return '***';
    return `...${s.slice(-4)}`;
}

function parseRetryAfterMs(retryAfterHeader, statusCode) {
    if (retryAfterHeader !== undefined && retryAfterHeader !== null) {
        const raw = Array.isArray(retryAfterHeader) ? retryAfterHeader[0] : String(retryAfterHeader).trim();
        const sec = Number(raw);
        if (Number.isFinite(sec) && sec > 0) {
            return Math.min(5 * 60 * 1000, Math.max(5 * 1000, Math.round(sec * 1000)));
        }
        const dateMs = Date.parse(raw);
        if (Number.isFinite(dateMs)) {
            const diff = dateMs - Date.now();
            if (diff > 0) return Math.min(5 * 60 * 1000, Math.max(5 * 1000, diff));
        }
    }
    return DEFAULT_COOLDOWN_MS[statusCode] || 60 * 1000;
}

function markCooldown(key, statusCode, retryAfterHeader) {
    const ms = parseRetryAfterMs(retryAfterHeader, statusCode);
    cooldownMap.set(key, Date.now() + ms);
    return ms;
}

function pickRandom(list) {
    return list[Math.floor(Math.random() * list.length)];
}

function pickKey(keys, exclude = new Set()) {
    const remaining = keys.filter(k => !exclude.has(k));
    if (remaining.length === 0) return null;

    const now = Date.now();
    const healthy = remaining.filter(k => (cooldownMap.get(k) || 0) <= now);
    if (healthy.length > 0) {
        return pickRandom(healthy);
    }

    // All remaining keys are in cooldown — try the one expiring soonest.
    let soonest = remaining[0];
    let soonestTs = cooldownMap.get(soonest) || 0;
    for (let i = 1; i < remaining.length; i++) {
        const ts = cooldownMap.get(remaining[i]) || 0;
        if (ts < soonestTs) {
            soonest = remaining[i];
            soonestTs = ts;
        }
    }
    return soonest;
}

function createHttpError(message, statusCode, retryAfter) {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (retryAfter !== undefined) err.retryAfter = retryAfter;
    return err;
}

/**
 * Execute an async provider call using a randomly chosen key from `envName`.
 * Retries immediately with another key on 429/402/401/403.
 * @param {string} envName
 * @param {string} label - short log label (e.g. 'Groq LLM', 'Cartesia TTS')
 * @param {(apiKey: string) => Promise<T>} fn
 * @returns {Promise<T>}
 * @template T
 */
async function runWithKeyPool(envName, label, fn) {
    const keys = getKeys(envName);
    if (keys.length === 0) {
        throw new Error(`${envName} is not set in .env`);
    }

    const maxTries = Math.min(keys.length, MAX_ATTEMPTS);
    const tried = new Set();
    let lastError = null;

    for (let attempt = 0; attempt < maxTries; attempt++) {
        const apiKey = pickKey(keys, tried);
        if (!apiKey) break;
        tried.add(apiKey);

        try {
            return await fn(apiKey);
        } catch (err) {
            lastError = err;
            const status = err && Number(err.statusCode);
            if (!RETRYABLE_STATUS_CODES.has(status)) {
                throw err;
            }

            const cooldownMs = markCooldown(apiKey, status, err.retryAfter);
            const hasMore = attempt + 1 < maxTries;
            if (hasMore) {
                console.warn(`[KEY_POOL] ${label} key ${maskKey(apiKey)} returned HTTP ${status} — cooldown ${Math.round(cooldownMs / 1000)}s, retrying with another key`);
                continue;
            }
            console.warn(`[KEY_POOL] ${label} key ${maskKey(apiKey)} returned HTTP ${status} — cooldown ${Math.round(cooldownMs / 1000)}s (no backup key left)`);
            throw err;
        }
    }

    throw lastError || new Error(`${envName} request failed`);
}

function resetCooldowns() {
    cooldownMap.clear();
    poolCache.clear();
}

module.exports = {
    getKeys,
    hasAnyKey,
    maskKey,
    createHttpError,
    runWithKeyPool,
    resetCooldowns
};
