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

module.exports = { clickToCall };
