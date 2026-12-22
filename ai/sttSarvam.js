/**
 * ai/sttSarvam.js
 * Sarvam AI Speech-to-Text REST integration (Saaras v4 / Saarika).
 * Optimized for 8kHz Indian Hindi & Hinglish telephony audio.
 */

const https = require('https');
const FormData = require('form-data');

const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 10 });
const DEFAULT_SARVAM_STT_MODEL = 'saaras:v4';

/**
 * Transcribe WAV audio buffer using Sarvam AI's REST STT endpoint.
 * @param {Buffer} audioBuffer
 * @param {string} [mimeType='audio/wav']
 * @param {string} [language='hi'] - ISO-639-1 or BCP-47 (mapped to hi-IN)
 * @returns {Promise<string>}
 */
function transcribeAudio(audioBuffer, mimeType = 'audio/wav', language = 'hi') {
    const apiKey = process.env.API_KEY_sarvam;
    if (!apiKey) throw new Error('API_KEY_sarvam is not set in .env');

    const langCode = language && language.includes('-')
        ? language
        : (language === 'en' ? 'en-IN' : 'hi-IN');

    const model = (process.env.SARVAM_STT_MODEL || DEFAULT_SARVAM_STT_MODEL).trim();
    const form = new FormData();
    form.append('file', audioBuffer, { filename: 'audio.wav', contentType: mimeType });
    form.append('model', model);
    form.append('mode', 'transcribe');
    form.append('language_code', langCode);

    return new Promise((resolve, reject) => {
        const req = https.request({
            hostname: 'api.sarvam.ai',
            path: '/speech-to-text',
            method: 'POST',
            agent: httpsAgent,
            headers: {
                ...form.getHeaders(),
                'api-subscription-key': apiKey
            }
        }, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                try {
                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        return reject(new Error(`Sarvam STT API error ${res.statusCode}: ${body}`));
                    }
                    const data = JSON.parse(body);
                    resolve((data.transcript || data.text || '').trim());
                } catch (e) {
                    reject(new Error('Failed to parse Sarvam STT response: ' + e.message));
                }
            });
        });

        req.setTimeout(10000, () => req.destroy(new Error('Sarvam STT request timed out after 10000ms')));
        req.on('error', reject);
        form.pipe(req);
    });
}

module.exports = { transcribeAudio };
