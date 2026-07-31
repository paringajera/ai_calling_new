/**
 * ai/ttsSarvam.js
 * Sarvam AI Text-to-Speech provider (WebSocket streaming API)
 *
 * Returns raw MULAW (G.711) audio Buffer from a text string — requests
 * mulaw output directly at 8000Hz so no decoding/resampling is needed,
 * unlike Sarvam's MP3 default. Selected via TTS_PROVIDER in .env (see
 * ai/tts.js, the provider dispatcher).
 *
 * Requires in .env:
 *   API_KEY_sarvam - from https://dashboard.sarvam.ai
 * Optional:
 *   SARVAM_MODEL          - default 'bulbul:v3'
 *   SARVAM_LANGUAGE_CODE  - default 'hi-IN'
 *   SARVAM_SPEAKER        - default 'shubh'
 *   SARVAM_PACE           - default 1
 */

const WebSocket = require('ws');
const { stripMarkdown } = require('./textUtils');

const DEFAULT_MODEL = 'bulbul:v3';
const DEFAULT_LANGUAGE = 'hi-IN';
const DEFAULT_SPEAKER = 'shubh';
const DEFAULT_PACE = 1;
const CONNECT_TIMEOUT_MS = 8000;

/**
 * Synthesize text to MULAW speech using Sarvam's streaming TTS WebSocket API.
 * @param {string} text
 * @param {string} [forceLang] - overrides SARVAM_LANGUAGE_CODE for this call (e.g. 'hi-IN')
 * @returns {Promise<Buffer>} raw MULAW audio buffer (8kHz)
 */
function synthesizeSpeech(text, forceLang = null) {
    const apiKey = process.env.API_KEY_sarvam;
    if (!apiKey) throw new Error('API_KEY_sarvam is not set in .env');

    const model = process.env.SARVAM_MODEL || DEFAULT_MODEL;
    const language = forceLang || process.env.SARVAM_LANGUAGE_CODE || DEFAULT_LANGUAGE;
    const speaker = process.env.SARVAM_SPEAKER || DEFAULT_SPEAKER;
    const pace = Number(process.env.SARVAM_PACE) || DEFAULT_PACE;
    const cleanText = stripMarkdown(text);

    return new Promise((resolve, reject) => {
        const url = `wss://api.sarvam.ai/text-to-speech/ws?model=${encodeURIComponent(model)}&send_completion_event=true`;
        const ws = new WebSocket(url, { headers: { 'Api-Subscription-Key': apiKey } });

        const audioChunks = [];
        let settled = false;

        const connectTimer = setTimeout(() => fail(new Error('Sarvam TTS connection timed out')), CONNECT_TIMEOUT_MS);

        function fail(err) {
            if (settled) return;
            settled = true;
            clearTimeout(connectTimer);
            try { ws.close(); } catch (e) { /* already closing/closed */ }
            reject(err);
        }

        function succeed() {
            if (settled) return;
            settled = true;
            clearTimeout(connectTimer);
            resolve(Buffer.concat(audioChunks));
        }

        ws.on('open', () => {
            clearTimeout(connectTimer);
            ws.send(JSON.stringify({
                type: 'config',
                data: {
                    model,
                    target_language_code: language,
                    speaker,
                    pace,
                    speech_sample_rate: 8000,
                    output_audio_codec: 'mulaw'
                }
            }));
            ws.send(JSON.stringify({ type: 'text', data: { text: cleanText } }));
            ws.send(JSON.stringify({ type: 'flush' }));
        });

        ws.on('message', (raw) => {
            let msg;
            try {
                msg = JSON.parse(raw.toString());
            } catch (e) {
                return fail(new Error('Failed to parse Sarvam TTS message: ' + e.message));
            }

            if (msg.type === 'audio') {
                audioChunks.push(Buffer.from(msg.data.audio, 'base64'));
            } else if (msg.type === 'event' && msg.data && msg.data.event_type === 'final') {
                ws.close();
                succeed();
            } else if (msg.type === 'error') {
                fail(new Error('Sarvam TTS error: ' + (msg.data && msg.data.message || 'unknown error')));
            }
        });

        ws.on('error', (err) => fail(new Error('Sarvam TTS WebSocket error: ' + err.message)));

        ws.on('close', () => {
            // Some responses may close right after 'final' without another
            // event — if we already have audio and nothing settled the
            // promise yet, resolve with what was received rather than hang.
            if (!settled && audioChunks.length > 0) succeed();
            else if (!settled) fail(new Error('Sarvam TTS connection closed before any audio was received'));
        });
    });
}

module.exports = { synthesizeSpeech };
