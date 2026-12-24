/**
 * ai/stt.js
 * STT provider dispatcher — selects between Sarvam AI (Saaras Hindi) and
 * Groq Whisper based on STT_PROVIDER (configured in .env or Configuration UI),
 * with automatic fallback to Groq if Sarvam is unavailable or fails.
 */

const groq = require('./groq');
const sarvam = require('./sttSarvam');
const { hasAnyKey } = require('./apiKeyPool');

const PROVIDERS = { groq, sarvam };

function getDefaultProvider() {
    if (process.env.STT_PROVIDER) {
        return process.env.STT_PROVIDER.toLowerCase();
    }
    return process.env.API_KEY_sarvam ? 'sarvam' : 'groq';
}

async function transcribeAudio(audioBuffer, mimeType = 'audio/wav', language = 'hi') {
    const providerName = getDefaultProvider();
    const provider = PROVIDERS[providerName];
    if (!provider) {
        throw new Error(`Unknown STT_PROVIDER "${providerName}" — expected one of: ${Object.keys(PROVIDERS).join(', ')}`);
    }

    try {
        return await provider.transcribeAudio(audioBuffer, mimeType, language);
    } catch (err) {
        if (providerName === 'sarvam' && hasAnyKey('GROQ_API_KEY')) {
            console.warn(`[STT] Sarvam failed (${err.message}); falling back to Groq Whisper`);
            return await groq.transcribeAudio(audioBuffer, mimeType, language);
        }
        throw err;
    }
}

module.exports = { transcribeAudio, getDefaultProvider };
