/**
 * voice/userDetails.js
 * Fetches per-call caller details from the configured user-details API when
 * an incoming telephony call starts. Reads settings dynamically from
 * config/appConfig.js so changes made in Configuration UI apply immediately.
 */

const appConfig = require('../config/appConfig');

/**
 * Normalize a phone number into the configured format.
 * - 'with_91' (default): "919876543210"
 * - 'last_10': "9876543210"
 * - 'raw': digits/string trimmed without stripping country prefix
 *
 * @param {string} rawNumber
 * @param {string} [format='with_91']
 * @returns {string}
 */
function normalizeMobileNumber(rawNumber, format = 'with_91') {
    const rawStr = String(rawNumber || '').trim();
    if (!rawStr) return '';

    const digits = rawStr.replace(/\D/g, '');
    if (format === 'raw') {
        return rawStr.replace(/^\+/, '');
    }
    if (!digits) return '';

    if (format === 'last_10') {
        return digits.slice(-10);
    }

    // Default: 'with_91' -> e.g. 919876543210
    if (digits.length === 10) {
        return `91${digits}`;
    }
    if (digits.length === 11 && digits.startsWith('0')) {
        return `91${digits.slice(1)}`;
    }
    return digits;
}

/**
 * Read a field (supports simple keys or dot-paths like "user.name") case-insensitively.
 * @param {Object} obj
 * @param {string} fieldPath
 * @returns {string}
 */
function readField(obj, fieldPath) {
    if (!obj || typeof obj !== 'object' || !fieldPath) return '';
    const parts = String(fieldPath).split('.').map(s => s.trim()).filter(Boolean);
    let cur = obj;
    for (const part of parts) {
        if (!cur || typeof cur !== 'object') return '';
        if (cur[part] !== undefined) {
            cur = cur[part];
        } else {
            const matchKey = Object.keys(cur).find(k => k.toLowerCase() === part.toLowerCase());
            if (!matchKey) return '';
            cur = cur[matchKey];
        }
    }
    if (cur === null || cur === undefined || typeof cur === 'object') return '';
    return String(cur).trim();
}

/**
 * Execute the caller lookup HTTP request using `cfg` (merged over saved config).
 * @param {string} rawNumber
 * @param {Object} [overrideCfg]
 * @returns {Promise<Object>}
 */
async function executeLookup(rawNumber, overrideCfg = null) {
    const savedCfg = appConfig.getConfig().callerLookup;
    const cfg = overrideCfg ? { ...savedCfg, ...overrideCfg } : savedCfg;

    const mobileNumber = normalizeMobileNumber(rawNumber, cfg.numberFormat || 'with_91');
    if (!mobileNumber) {
        return { success: false, skipped: true, error: 'Caller mobile number is empty', mobileNumber: '' };
    }

    const baseUrl = String(cfg.url || '').trim();
    const method = String(cfg.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
    const paramName = String(cfg.paramName || 'mobile_number').trim() || 'mobile_number';
    const timeoutMs = Number(cfg.timeoutMs) || 4000;

    let headers = { Accept: 'application/json' };
    if (cfg.headersJson) {
        try {
            const parsedHeaders = JSON.parse(cfg.headersJson);
            if (parsedHeaders && typeof parsedHeaders === 'object') {
                headers = { ...headers, ...parsedHeaders };
            }
        } catch (err) {
            console.warn('[USER_DETAILS] Invalid headersJson, ignoring:', err.message);
        }
    }

    let targetUrl;
    let body;
    try {
        const parsed = new URL(baseUrl);
        if (method === 'GET') {
            parsed.searchParams.set(paramName, mobileNumber);
            targetUrl = parsed.toString();
        } else {
            targetUrl = parsed.toString();
            if (!headers['Content-Type'] && !headers['content-type']) {
                headers['Content-Type'] = 'application/json';
            }
            body = JSON.stringify({ [paramName]: mobileNumber });
        }
    } catch (err) {
        return { success: false, mobileNumber, error: `Invalid URL (${baseUrl}): ${err.message}` };
    }

    const res = await fetch(targetUrl, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeoutMs)
    });

    const text = await res.text();
    let data = null;
    try {
        data = JSON.parse(text);
    } catch (e) {
        return {
            success: false,
            status: res.status,
            method,
            url: targetUrl,
            mobileNumber,
            error: `Non-JSON response (${res.status}): ${text.slice(0, 200)}`
        };
    }

    if (!res.ok) {
        return {
            success: false,
            status: res.status,
            method,
            url: targetUrl,
            mobileNumber,
            data,
            error: `API returned HTTP ${res.status}`
        };
    }

    const record = (data && typeof data.data === 'object' && data.data !== null) ? data.data : data;
    const name = readField(record, cfg.nameField || 'name');
    const number = readField(record, cfg.numberField || 'number');

    return {
        success: true,
        status: res.status,
        method,
        url: targetUrl,
        mobileNumber,
        data,
        extracted: { name, number },
        record
    };
}

/**
 * Fetch caller details for a single live call.
 * Returns null when disabled, missing number, or on error so the call never stalls.
 *
 * @param {string} rawNumber
 * @returns {Promise<{ mobileNumber: string, name: string, number: string, raw: Object } | null>}
 */
async function fetchCallerDetails(rawNumber) {
    const cfg = appConfig.getConfig().callerLookup;
    if (!cfg.enabled) {
        console.log('[USER_DETAILS] Caller lookup is disabled in configuration');
        return null;
    }

    try {
        const result = await executeLookup(rawNumber);
        if (result.skipped) {
            console.log('[USER_DETAILS] Skipping lookup — empty caller number');
            return null;
        }
        if (!result.success) {
            console.warn(`[USER_DETAILS] Lookup failed (${result.mobileNumber}): ${result.error}`);
            return null;
        }

        const { name, number } = result.extracted || {};
        if (!name && !number) {
            console.log('[USER_DETAILS] Response had neither name nor number:', JSON.stringify(result.data).slice(0, 200));
            return null;
        }

        console.log(`[USER_DETAILS] Loaded for ${result.mobileNumber}: name="${name}", cs_number="${number}"`);
        return {
            mobileNumber: result.mobileNumber,
            name,
            number,
            raw: result.record
        };
    } catch (err) {
        console.error(`[USER_DETAILS] Lookup error for ${rawNumber}:`, err.message);
        return null;
    }
}

/**
 * Test caller lookup directly from the Configuration UI.
 * @param {string} rawNumber
 * @param {Object} [overrideCfg]
 * @returns {Promise<Object>}
 */
async function testCallerLookup(rawNumber, overrideCfg = null) {
    try {
        return await executeLookup(rawNumber, overrideCfg);
    } catch (err) {
        return {
            success: false,
            mobileNumber: normalizeMobileNumber(rawNumber, overrideCfg?.numberFormat || 'with_91'),
            error: err.message
        };
    }
}

module.exports = {
    normalizeMobileNumber,
    fetchCallerDetails,
    testCallerLookup
};
