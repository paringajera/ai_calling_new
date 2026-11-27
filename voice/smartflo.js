/**
 * voice/smartflo.js
 * Tata Tele Smartflo "click to call" — dials this business's own caller_id
 * number first, then bridges to the customer once that leg answers. Used to
 * trigger an outbound call from the control panel instead of a manual dial.
 */
const https = require('https');

const SMARTFLO_HOST = 'api-smartflo.tatateleservices.com';
const SMARTFLO_PATH = '/v1/click_to_call_support';

/**
 * @param {Object} opts
 * @param {string} opts.customerNumber - customer's number to dial (digits only, with country code)
 * @param {number} [opts.callTimeout] - max total call duration in seconds
 * @param {number} [opts.customerRingTimeout] - how long to ring the customer leg before giving up
 * @param {string} [opts.customIdentifier] - opaque id Smartflo echoes back, for correlating with your own records
 * @returns {Promise<Object>} parsed JSON response from Smartflo
 */
function clickToCall({ customerNumber, callTimeout = 120, customerRingTimeout = 30, customIdentifier }) {
    const apiKey = process.env.SMARTFLO_API_KEY;
    const callerId = process.env.SMARTFLO_CALLER_ID;
    const token = (process.env.SMARTFLO_TOKEN || process.env.SMARTFLO_API_TOKEN || '').trim();

    if (!apiKey) throw new Error('SMARTFLO_API_KEY is not set in .env');
    if (!callerId) throw new Error('SMARTFLO_CALLER_ID is not set in .env');
    if (!customerNumber) throw new Error('customerNumber is required');

    const authToken = token || apiKey; // fallback to apiKey if token not separated

    const payload = JSON.stringify({
        api_key: apiKey,
        customer_number: customerNumber,
        async: 1,
        caller_id: callerId,
        customer_ring_timeout: customerRingTimeout,
        call_timeout: callTimeout,
        custom_identifier: customIdentifier || `call-${Date.now().toString(36)}`
    });

    const headers = {
        'accept': 'application/json',
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload)
    };

    if (authToken) {
        headers['Authorization'] = authToken.startsWith('Bearer ') ? authToken : `Bearer ${authToken}`;
    }

    return new Promise((resolve, reject) => {
        const req = https.request({
            hostname: SMARTFLO_HOST,
            path: SMARTFLO_PATH,
            method: 'POST',
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                let data;
                try {
                    data = JSON.parse(body);
                } catch (e) {
                    return reject(new Error(`Smartflo returned non-JSON response (${res.statusCode}): ${body}`));
                }
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve(data);
                } else {
                    reject(new Error(`Smartflo API error ${res.statusCode}: ${JSON.stringify(data)}`));
                }
            });
        });

        req.on('error', reject);
        req.write(payload);
        req.end();
    });
}

const SMARTFLO_CALL_OPTIONS_PATH = '/v1/call/options';

/**
 * Transfer an active live call to a destination number/intercom via Smartflo
 * Call Operations API (type: "4" = Transfer).
 *
 * @param {Object} opts
 * @param {string} opts.callId      - Active Smartflo call_id (stream start.callSid)
 * @param {string} opts.destination - Target CS/agent number or intercom to connect
 * @returns {Promise<Object>} parsed JSON response from Smartflo
 */
function transferCall({ callId, destination }) {
    const token = (process.env.SMARTFLO_TOKEN || process.env.SMARTFLO_API_TOKEN || '').trim();
    const apiKey = (process.env.SMARTFLO_API_KEY || '').trim();

    if (!token && !apiKey) {
        throw new Error('SMARTFLO_TOKEN is not set in .env');
    }
    if (!callId) {
        throw new Error('callId is required to transfer an active call');
    }
    if (!destination) {
        throw new Error('destination number is required to transfer an active call');
    }

    const authToken = token || apiKey;
    const cleanDestination = String(destination).trim();

    const payload = JSON.stringify({
        type: '4',
        call_id: String(callId),
        intercom: cleanDestination
    });

    const headers = {
        'accept': 'application/json',
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        'Authorization': authToken.startsWith('Bearer ') ? authToken : `Bearer ${authToken}`
    };

    console.log(`[SMARTFLO] Initiating call transfer: call_id=${callId} -> intercom=${cleanDestination}`);

    return new Promise((resolve, reject) => {
        const req = https.request({
            hostname: SMARTFLO_HOST,
            path: SMARTFLO_CALL_OPTIONS_PATH,
            method: 'POST',
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                let data;
                try {
                    data = JSON.parse(body);
                } catch (e) {
                    return reject(new Error(`Smartflo transfer returned non-JSON response (${res.statusCode}): ${body}`));
                }
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    console.log(`[SMARTFLO] Transfer accepted for call_id=${callId}:`, JSON.stringify(data));
                    resolve(data);
                } else {
                    reject(new Error(`Smartflo transfer API error ${res.statusCode}: ${JSON.stringify(data)}`));
                }
            });
        });

        req.setTimeout(8000, () => req.destroy(new Error('Smartflo transfer API request timed out after 8000ms')));
        req.on('error', reject);
        req.write(payload);
        req.end();
    });
}

const SMARTFLO_HANGUP_PATH = '/v1/call/hangup';

/**
 * Terminate an active live call via Smartflo Call Hangup API.
 * Pass either `callId` or `refId` (never both).
 *
 * @param {Object} opts
 * @param {string} [opts.callId]
 * @param {string} [opts.refId]
 * @returns {Promise<Object>}
 */
function hangupCall({ callId, refId }) {
    const token = (process.env.SMARTFLO_TOKEN || process.env.SMARTFLO_API_TOKEN || '').trim();
    const apiKey = (process.env.SMARTFLO_API_KEY || '').trim();

    if (!token && !apiKey) {
        throw new Error('SMARTFLO_TOKEN is not set in .env');
    }
    if (!callId && !refId) {
        throw new Error('callId or refId is required to hang up a call');
    }

    const authToken = token || apiKey;
    const bodyObj = callId ? { call_id: String(callId) } : { ref_id: String(refId) };
    const payload = JSON.stringify(bodyObj);

    const headers = {
        'accept': 'application/json',
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        'Authorization': authToken.startsWith('Bearer ') ? authToken : `Bearer ${authToken}`
    };

    console.log(`[SMARTFLO] Hanging up call:`, JSON.stringify(bodyObj));

    return new Promise((resolve, reject) => {
        const req = https.request({
            hostname: SMARTFLO_HOST,
            path: SMARTFLO_HANGUP_PATH,
            method: 'POST',
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                let data;
                try {
                    data = JSON.parse(body);
                } catch (e) {
                    return reject(new Error(`Smartflo hangup returned non-JSON response (${res.statusCode}): ${body}`));
                }
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    console.log(`[SMARTFLO] Hangup accepted:`, JSON.stringify(data));
                    resolve(data);
                } else {
                    reject(new Error(`Smartflo hangup API error ${res.statusCode}: ${JSON.stringify(data)}`));
                }
            });
        });

        req.setTimeout(8000, () => req.destroy(new Error('Smartflo hangup API request timed out after 8000ms')));
        req.on('error', reject);
        req.write(payload);
        req.end();
    });
}

module.exports = { clickToCall, transferCall, hangupCall };
