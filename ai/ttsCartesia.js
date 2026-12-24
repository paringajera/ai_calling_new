/**
 * ai/ttsCartesia.js
 * Cartesia Text-to-Speech provider
 *
 * Returns raw MULAW (G.711) audio Buffer from a text string. Cartesia
 * supports raw pcm_mulaw output directly, so unlike Google's WAV-wrapped
 * response there's no container to strip. Selected via TTS_PROVIDER in .env
 * (see ai/tts.js, the provider dispatcher).
 *
 * Requires in .env:
 *   CARTESIA_API_KEY  - from https://play.cartesia.ai
 *   CARTESIA_VOICE_ID - a voice UUID from Cartesia's voice library
 * Optional:
 *   CARTESIA_MODEL     - default 'sonic-3.5'
 *   CARTESIA_LANGUAGE  - default 'hi'
 */

const https = require('https');
const { stripMarkdown } = require('./textUtils');
const { runWithKeyPool, createHttpError } = require('./apiKeyPool');

const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 10 });
const CARTESIA_API_VERSION = '2026-03-01';
const DEFAULT_MODEL = 'sonic-3.5';
const DEFAULT_LANGUAGE = 'hi';

/**
 * Synthesize text to MULAW speech using Cartesia's TTS API.
 * When `onChunk` is supplied, raw pcm_mulaw bytes are emitted immediately as
 * they stream from Cartesia (cutting time-to-first-audio dramatically).
 * @param {string} text
 * @param {string} [forceLang] - overrides CARTESIA_LANGUAGE for this call
 * @param {Function|null} [onChunk] - optional streaming callback receiving Buffer chunks
 * @returns {Promise<Buffer>} raw MULAW audio buffer (8kHz)
 */
function synthesizeSpeech(text, forceLang = null, onChunk = null) {
    const voiceId = process.env.CARTESIA_VOICE_ID;
    if (!voiceId) throw new Error('CARTESIA_VOICE_ID is not set in .env');

    const modelId = process.env.CARTESIA_MODEL || DEFAULT_MODEL;
    const language = forceLang || process.env.CARTESIA_LANGUAGE || DEFAULT_LANGUAGE;
    const cleanText = stripMarkdown(text);

    const payload = JSON.stringify({
        model_id: modelId,
        transcript: cleanText,
        voice: { mode: 'id', id: voiceId },
        language,
        output_format: {
            container: 'raw',
            encoding: 'pcm_mulaw',
            sample_rate: 8000
        }
    });

    return runWithKeyPool('CARTESIA_API_KEY', 'Cartesia TTS', (apiKey) => {
        return new Promise((resolve, reject) => {
            const req = https.request({
                hostname: 'api.cartesia.ai',
                path: '/tts/bytes',
                method: 'POST',
                agent: httpsAgent,
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(payload),
                    'Authorization': `Bearer ${apiKey}`,
                    'Cartesia-Version': CARTESIA_API_VERSION
                }
            }, (res) => {
                const chunks = [];
                const isOk = res.statusCode === 200;
                res.on('data', chunk => {
                    chunks.push(chunk);
                    if (isOk && typeof onChunk === 'function' && chunk.length > 0) {
                        onChunk(chunk);
                    }
                });
                res.on('end', () => {
                    const body = Buffer.concat(chunks);
                    if (!isOk) {
                        return reject(createHttpError(
                            `Cartesia TTS API error ${res.statusCode}: ${body.toString('utf8').slice(0, 500)}`,
                            res.statusCode,
                            res.headers['retry-after']
                        ));
                    }
                    // container: 'raw' + pcm_mulaw returns audio bytes directly — nothing to strip.
                    resolve(body);
                });
            });

            req.on('error', reject);
            req.write(payload);
            req.end();
        });
    });
}

module.exports = { synthesizeSpeech };
