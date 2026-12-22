/**
 * ai/tts.js
 * TTS provider dispatcher — picks which TTS service to use based on
 * TTS_PROVIDER in .env, so you can flip between them without touching any
 * calling code (voice/pipeline.js just calls synthesizeSpeech() as before).
 *
 *   TTS_PROVIDER=google     (default) — Google Cloud TTS, Wavenet voices
 *   TTS_PROVIDER=cartesia   — Cartesia TTS (needs CARTESIA_API_KEY + CARTESIA_VOICE_ID)
 *   TTS_PROVIDER=sarvam     — Sarvam AI TTS (needs API_KEY_sarvam)
 *
 * All providers return the same thing: a Promise<Buffer> of raw MULAW
 * (G.711) audio at 8kHz, ready to hand to voice/pipeline.js's _playAudio().
 */

const google = require('./ttsGoogle');
const cartesia = require('./ttsCartesia');
const sarvam = require('./ttsSarvam');

const PROVIDERS = { google, cartesia, sarvam };

/**
 * Synthesize text to MULAW speech using whichever provider TTS_PROVIDER
 * selects in .env.
 * @param {string} text
 * @param {string} [forceLang]
 * @returns {Promise<Buffer>} raw MULAW audio buffer (8kHz)
 */
function synthesizeSpeech(text, forceLang = null, onChunk = null) {
    const providerName = (process.env.TTS_PROVIDER || 'google').toLowerCase();
    const provider = PROVIDERS[providerName];
    if (!provider) {
        throw new Error(`Unknown TTS_PROVIDER "${providerName}" — expected one of: ${Object.keys(PROVIDERS).join(', ')}`);
    }
    return provider.synthesizeSpeech(text, forceLang, onChunk);
}

// Google-specific language-detection helper, re-exported for backward
// compatibility (ai/index.js exports it) — not part of the provider-switch
// contract itself, since Cartesia handles language selection differently.
module.exports = { synthesizeSpeech, selectVoice: google.selectVoice };
