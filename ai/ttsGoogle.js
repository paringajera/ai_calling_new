/**
 * ai/ttsGoogle.js
 * Google Cloud Text-to-Speech provider
 * Reference: Lyra Voice AI Agent (App.jsx) - speakText()
 *
 * Returns raw MULAW (G.711) audio Buffer from a text string. Automatically
 * detects Hindi / Gujarati / English language. Selected via TTS_PROVIDER in
 * .env (see ai/tts.js, the provider dispatcher).
 */

const https = require('https');
const { stripMarkdown } = require('./textUtils');

/**
 * Synthesize text to MULAW speech using Google TTS API.
 *
 * @param {string} text          - Text to synthesize
 * @param {string} [forceLang]   - Optional: 'hi', 'gu', 'en' to override auto-detect
 * @returns {Promise<Buffer>}    - raw MULAW audio buffer (8kHz)
 */
async function synthesizeSpeech(text, forceLang = null) {
    const apiKey = process.env.GOOGLE_TTS_API_KEY;
    if (!apiKey) throw new Error('GOOGLE_TTS_API_KEY is not set in .env');

    // The LLM can't be relied on to always follow "no markdown" — strip it
    // defensively so a slip never reaches a transcript/log looking broken,
    // regardless of what the current voice happens to do with the symbols.
    const cleanText = stripMarkdown(text);
    const { languageCode, voiceName } = selectVoice(cleanText, forceLang);

    const payload = JSON.stringify({
        input: { text: cleanText },
        voice: { languageCode, name: voiceName },
        audioConfig: {
            audioEncoding: 'MULAW',
            sampleRateHertz: 8000
        }
    });

    return new Promise((resolve, reject) => {
        const req = https.request({
            hostname: 'texttospeech.googleapis.com',
            path: `/v1/text:synthesize?key=${apiKey}`,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload)
            }
        }, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                try {
                    if (res.statusCode !== 200) {
                        return reject(new Error(`Google TTS API error ${res.statusCode}: ${body}`));
                    }
                    const data = JSON.parse(body);
                    if (!data.audioContent) {
                        return reject(new Error('No audioContent in Google TTS response'));
                    }
                    // Google wraps MULAW output in a WAV container (RIFF/fmt/fact/data
                    // chunks) rather than returning raw bytes — strip it, or the header
                    // bytes get played back as a burst of noise at the start of every reply.
                    resolve(extractMulawPayload(Buffer.from(data.audioContent, 'base64')));
                } catch (e) {
                    reject(new Error('Failed to parse Google TTS response: ' + e.message));
                }
            });
        });

        req.on('error', reject);
        req.write(payload);
        req.end();
    });
}

/**
 * Strip the WAV container Google returns for MULAW-encoded output, leaving
 * only the raw mulaw payload. Walks RIFF chunks properly (header size varies
 * — e.g. an extra "fact" chunk for non-PCM formats) rather than assuming a
 * fixed offset.
 * @param {Buffer} buf
 * @returns {Buffer} raw mulaw bytes
 */
function extractMulawPayload(buf) {
    if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF') {
        return buf; // not WAV-wrapped, nothing to strip
    }

    let offset = 12; // past "RIFF" + size(4) + "WAVE"
    while (offset + 8 <= buf.length) {
        const chunkId = buf.toString('ascii', offset, offset + 4);
        const chunkSize = buf.readUInt32LE(offset + 4);
        const chunkStart = offset + 8;

        if (chunkId === 'data') {
            return buf.subarray(chunkStart, chunkStart + chunkSize);
        }

        offset = chunkStart + chunkSize + (chunkSize % 2); // chunks are word-aligned
    }

    return buf; // no data chunk found — fall back to returning as-is
}

/**
 * Detect language from text content and return voice config.
 * @param {string} text
 * @param {string|null} forceLang
 * @returns {{ languageCode: string, voiceName: string }}
 */
function selectVoice(text, forceLang = null) {
    let lang = forceLang;

    if (!lang) {
        const hasHindi = /[ऀ-ॿ]/.test(text);
        const hasGujarati = /[઀-૿]/.test(text);
        if (hasHindi) lang = 'hi';
        else if (hasGujarati) lang = 'gu';
        else lang = 'en';
    }

    // Wavenet: natural-sounding and ~3x faster to synthesize than Chirp3-HD
    // (measured ~1s vs ~3.3s for the same text) — keeps per-turn latency low.
    const VOICE_MAP = {
        hi: { languageCode: 'hi-IN', voiceName: 'hi-IN-Wavenet-A' },
        gu: { languageCode: 'gu-IN', voiceName: 'gu-IN-Wavenet-A' },
        en: { languageCode: 'en-US', voiceName: 'en-US-Wavenet-F' }
    };

    const selected = VOICE_MAP[lang] || VOICE_MAP['en'];
    return { languageCode: selected.languageCode, voiceName: selected.voiceName };
}

module.exports = { synthesizeSpeech, selectVoice };
