/**
 * config/appConfig.js
 * Persistent runtime configuration store (config/app_config.json) for:
 * - Incoming caller lookup API (URL, param, format, response field mapping)
 * - Customer Support (CS) bridge / transfer behavior
 * - Smartflo telephony overrides
 * - LLM & TTS provider preferences
 *
 * Non-secret settings and optional overrides are applied immediately to
 * process.env on load and on save so changes take effect without restarting.
 */

const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'app_config.json');

// Snapshot initial .env values so clearing an override restores the .env value.
const ENV_DEFAULTS = {
    SMARTFLO_CALLER_ID: process.env.SMARTFLO_CALLER_ID || '',
    SMARTFLO_API_KEY: process.env.SMARTFLO_API_KEY || '',
    SMARTFLO_TOKEN: process.env.SMARTFLO_TOKEN || '',
    LLM_PROVIDER: process.env.LLM_PROVIDER || 'groq',
    STT_PROVIDER: process.env.STT_PROVIDER || (process.env.API_KEY_sarvam ? 'sarvam' : 'groq'),
    GROQ_STT_MODEL: process.env.GROQ_STT_MODEL || 'whisper-large-v3',
    TTS_PROVIDER: process.env.TTS_PROVIDER || 'cartesia',
    CARTESIA_VOICE_ID: process.env.CARTESIA_VOICE_ID || '',
    CARTESIA_LANGUAGE: process.env.CARTESIA_LANGUAGE || 'hi',
    SARVAM_SPEAKER: process.env.SARVAM_SPEAKER || 'shubh',
    SARVAM_LANGUAGE_CODE: process.env.SARVAM_LANGUAGE_CODE || 'hi-IN',
    SARVAM_PACE: process.env.SARVAM_PACE || '1',
    VAD_SILENCE_MS: process.env.VAD_SILENCE_MS || '450',
    VAD_SILENCE_THRESHOLD: process.env.VAD_SILENCE_THRESHOLD || '200',
    VAD_NOISE_MARGIN: process.env.VAD_NOISE_MARGIN || '2.5',
    VAD_CONFIRM_CHUNKS: process.env.VAD_CONFIRM_CHUNKS || '3',
    BARGE_IN_RMS_THRESHOLD: process.env.BARGE_IN_RMS_THRESHOLD || '500',
    BARGE_IN_NOISE_MARGIN: process.env.BARGE_IN_NOISE_MARGIN || '3.0',
    BARGE_IN_CONFIRM_CHUNKS: process.env.BARGE_IN_CONFIRM_CHUNKS || '3'
};

function getDefaults() {
    return {
        callerLookup: {
            enabled: true,
            url: (process.env.USER_DETAILS_API_URL || 'https://matsyafinancial.com/api/user-details').trim(),
            method: 'GET',
            paramName: 'mobile_number',
            numberFormat: 'with_91',
            nameField: 'name',
            numberField: 'number',
            headersJson: '{}',
            timeoutMs: 4000
        },
        csBridge: {
            enabled: true,
            fallbackNumber: '',
            useFallbackIfMissing: false,
            ringTimeoutSec: 35,
            callTimeoutSec: 300,
            waitTimeoutMs: 45000,
            autoHangupPeer: true,
            triggerHint: 'If the caller asks to talk to CS, customer support, or a human agent/representative, immediately call the `transfer_to_support` tool to connect them to the CS Transfer Number above. Do not ask the caller for the support number.'
        },
        smartflo: {
            callerId: ENV_DEFAULTS.SMARTFLO_CALLER_ID,
            apiKey: '',
            token: ''
        },
        voice: {
            llmProvider: ENV_DEFAULTS.LLM_PROVIDER,
            sttProvider: ENV_DEFAULTS.STT_PROVIDER,
            groqSttModel: ENV_DEFAULTS.GROQ_STT_MODEL,
            ttsProvider: ENV_DEFAULTS.TTS_PROVIDER,
            cartesiaVoiceId: ENV_DEFAULTS.CARTESIA_VOICE_ID,
            cartesiaLanguage: ENV_DEFAULTS.CARTESIA_LANGUAGE,
            sarvamSpeaker: ENV_DEFAULTS.SARVAM_SPEAKER,
            sarvamLanguageCode: ENV_DEFAULTS.SARVAM_LANGUAGE_CODE,
            sarvamPace: Number(ENV_DEFAULTS.SARVAM_PACE) || 1
        },
        vad: {
            silenceMs: clampNumber(ENV_DEFAULTS.VAD_SILENCE_MS, 450, 200, 3000),
            silenceThreshold: clampNumber(ENV_DEFAULTS.VAD_SILENCE_THRESHOLD, 200, 50, 3000),
            noiseMargin: clampNumber(ENV_DEFAULTS.VAD_NOISE_MARGIN, 2.5, 1.0, 8.0),
            confirmChunks: clampNumber(ENV_DEFAULTS.VAD_CONFIRM_CHUNKS, 3, 1, 10),
            bargeInRmsThreshold: clampNumber(ENV_DEFAULTS.BARGE_IN_RMS_THRESHOLD, 500, 100, 5000),
            bargeInNoiseMargin: clampNumber(ENV_DEFAULTS.BARGE_IN_NOISE_MARGIN, 3.0, 1.0, 8.0),
            bargeInConfirmChunks: clampNumber(ENV_DEFAULTS.BARGE_IN_CONFIRM_CHUNKS, 3, 1, 10)
        }
    };
}

function mergeConfig(base, stored = {}) {
    const out = getDefaults();
    if (stored.callerLookup && typeof stored.callerLookup === 'object') {
        out.callerLookup = { ...out.callerLookup, ...stored.callerLookup };
    }
    if (stored.csBridge && typeof stored.csBridge === 'object') {
        out.csBridge = { ...out.csBridge, ...stored.csBridge };
    }
    if (stored.smartflo && typeof stored.smartflo === 'object') {
        out.smartflo = { ...out.smartflo, ...stored.smartflo };
    }
    if (stored.voice && typeof stored.voice === 'object') {
        out.voice = { ...out.voice, ...stored.voice };
    }
    if (stored.vad && typeof stored.vad === 'object') {
        out.vad = { ...out.vad, ...stored.vad };
    }
    return out;
}

function applyToEnv(cfg) {
    process.env.SMARTFLO_CALLER_ID = cfg.smartflo.callerId || ENV_DEFAULTS.SMARTFLO_CALLER_ID;
    process.env.SMARTFLO_API_KEY = cfg.smartflo.apiKey || ENV_DEFAULTS.SMARTFLO_API_KEY;
    process.env.SMARTFLO_TOKEN = cfg.smartflo.token || ENV_DEFAULTS.SMARTFLO_TOKEN;

    process.env.LLM_PROVIDER = cfg.voice.llmProvider || ENV_DEFAULTS.LLM_PROVIDER;
    process.env.STT_PROVIDER = cfg.voice.sttProvider || ENV_DEFAULTS.STT_PROVIDER;
    process.env.GROQ_STT_MODEL = cfg.voice.groqSttModel || ENV_DEFAULTS.GROQ_STT_MODEL;
    process.env.TTS_PROVIDER = cfg.voice.ttsProvider || ENV_DEFAULTS.TTS_PROVIDER;
    process.env.CARTESIA_VOICE_ID = cfg.voice.cartesiaVoiceId || ENV_DEFAULTS.CARTESIA_VOICE_ID;
    process.env.CARTESIA_LANGUAGE = cfg.voice.cartesiaLanguage || ENV_DEFAULTS.CARTESIA_LANGUAGE;
    process.env.SARVAM_SPEAKER = cfg.voice.sarvamSpeaker || ENV_DEFAULTS.SARVAM_SPEAKER;
    process.env.SARVAM_LANGUAGE_CODE = cfg.voice.sarvamLanguageCode || ENV_DEFAULTS.SARVAM_LANGUAGE_CODE;
    process.env.SARVAM_PACE = String(cfg.voice.sarvamPace || ENV_DEFAULTS.SARVAM_PACE || 1);

    process.env.VAD_SILENCE_MS = String(cfg.vad.silenceMs ?? ENV_DEFAULTS.VAD_SILENCE_MS);
    process.env.VAD_SILENCE_THRESHOLD = String(cfg.vad.silenceThreshold ?? ENV_DEFAULTS.VAD_SILENCE_THRESHOLD);
    process.env.VAD_NOISE_MARGIN = String(cfg.vad.noiseMargin ?? ENV_DEFAULTS.VAD_NOISE_MARGIN);
    process.env.VAD_CONFIRM_CHUNKS = String(cfg.vad.confirmChunks ?? ENV_DEFAULTS.VAD_CONFIRM_CHUNKS);
    process.env.BARGE_IN_RMS_THRESHOLD = String(cfg.vad.bargeInRmsThreshold ?? ENV_DEFAULTS.BARGE_IN_RMS_THRESHOLD);
    process.env.BARGE_IN_NOISE_MARGIN = String(cfg.vad.bargeInNoiseMargin ?? ENV_DEFAULTS.BARGE_IN_NOISE_MARGIN);
    process.env.BARGE_IN_CONFIRM_CHUNKS = String(cfg.vad.bargeInConfirmChunks ?? ENV_DEFAULTS.BARGE_IN_CONFIRM_CHUNKS);
}

let cachedConfig = null;

function loadConfig() {
    if (cachedConfig) return cachedConfig;

    let stored = {};
    try {
        if (fs.existsSync(CONFIG_PATH)) {
            stored = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8') || '{}');
        }
    } catch (err) {
        console.error('[APP_CONFIG] Failed to read app_config.json:', err.message);
    }

    cachedConfig = mergeConfig(getDefaults(), stored);
    applyToEnv(cachedConfig);
    return cachedConfig;
}

function getConfig() {
    return loadConfig();
}

function maskSecret(val) {
    const s = String(val || '').trim();
    if (!s) return '';
    if (s.length <= 6) return '••••••';
    return `••••••${s.slice(-4)}`;
}

function getPublicConfig() {
    const cfg = loadConfig();
    const effectiveApiKey = cfg.smartflo.apiKey || ENV_DEFAULTS.SMARTFLO_API_KEY;
    const effectiveToken = cfg.smartflo.token || ENV_DEFAULTS.SMARTFLO_TOKEN;

    return {
        callerLookup: { ...cfg.callerLookup },
        csBridge: { ...cfg.csBridge },
        smartflo: {
            callerId: cfg.smartflo.callerId || ENV_DEFAULTS.SMARTFLO_CALLER_ID,
            hasApiKey: Boolean(effectiveApiKey),
            apiKeyMasked: maskSecret(effectiveApiKey),
            hasToken: Boolean(effectiveToken),
            tokenMasked: maskSecret(effectiveToken)
        },
        voice: { ...cfg.voice },
        vad: { ...cfg.vad }
    };
}

function clampNumber(val, fallback, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function saveConfig(incoming = {}) {
    const current = loadConfig();
    const next = mergeConfig(getDefaults(), current);

    if (incoming.callerLookup && typeof incoming.callerLookup === 'object') {
        const cl = incoming.callerLookup;
        if (cl.enabled !== undefined) next.callerLookup.enabled = Boolean(cl.enabled);
        if (cl.url !== undefined) {
            const urlStr = String(cl.url).trim();
            if (urlStr) {
                const parsed = new URL(urlStr);
                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                    throw new Error('Caller Lookup URL must start with http:// or https://');
                }
                next.callerLookup.url = urlStr;
            }
        }
        if (cl.method !== undefined) {
            const m = String(cl.method).toUpperCase();
            if (m === 'GET' || m === 'POST') next.callerLookup.method = m;
        }
        if (cl.paramName !== undefined) {
            const p = String(cl.paramName).trim();
            if (p) next.callerLookup.paramName = p;
        }
        if (cl.numberFormat !== undefined && ['with_91', 'last_10', 'raw'].includes(cl.numberFormat)) {
            next.callerLookup.numberFormat = cl.numberFormat;
        }
        if (cl.nameField !== undefined) next.callerLookup.nameField = String(cl.nameField).trim() || 'name';
        if (cl.numberField !== undefined) next.callerLookup.numberField = String(cl.numberField).trim() || 'number';
        if (cl.headersJson !== undefined) {
            const rawHeaders = String(cl.headersJson).trim() || '{}';
            JSON.parse(rawHeaders); // validate JSON
            next.callerLookup.headersJson = rawHeaders;
        }
        if (cl.timeoutMs !== undefined) {
            next.callerLookup.timeoutMs = clampNumber(cl.timeoutMs, 4000, 500, 15000);
        }
    }

    if (incoming.csBridge && typeof incoming.csBridge === 'object') {
        const cb = incoming.csBridge;
        if (cb.enabled !== undefined) next.csBridge.enabled = Boolean(cb.enabled);
        if (cb.fallbackNumber !== undefined) {
            next.csBridge.fallbackNumber = String(cb.fallbackNumber).replace(/[^\d]/g, '');
        }
        if (cb.useFallbackIfMissing !== undefined) next.csBridge.useFallbackIfMissing = Boolean(cb.useFallbackIfMissing);
        if (cb.ringTimeoutSec !== undefined) next.csBridge.ringTimeoutSec = clampNumber(cb.ringTimeoutSec, 35, 10, 120);
        if (cb.callTimeoutSec !== undefined) next.csBridge.callTimeoutSec = clampNumber(cb.callTimeoutSec, 300, 30, 3600);
        if (cb.waitTimeoutMs !== undefined) next.csBridge.waitTimeoutMs = clampNumber(cb.waitTimeoutMs, 45000, 10000, 120000);
        if (cb.autoHangupPeer !== undefined) next.csBridge.autoHangupPeer = Boolean(cb.autoHangupPeer);
        if (cb.triggerHint !== undefined) next.csBridge.triggerHint = String(cb.triggerHint).trim();
    }

    if (incoming.smartflo && typeof incoming.smartflo === 'object') {
        const sf = incoming.smartflo;
        if (sf.callerId !== undefined) next.smartflo.callerId = String(sf.callerId).replace(/[^\d]/g, '');
        if (sf.clearApiKey) {
            next.smartflo.apiKey = '';
        } else if (sf.apiKey && !String(sf.apiKey).startsWith('••••')) {
            next.smartflo.apiKey = String(sf.apiKey).trim();
        }
        if (sf.clearToken) {
            next.smartflo.token = '';
        } else if (sf.token && !String(sf.token).startsWith('••••')) {
            next.smartflo.token = String(sf.token).trim();
        }
    }

    if (incoming.voice && typeof incoming.voice === 'object') {
        const vc = incoming.voice;
        if (vc.llmProvider !== undefined && ['groq', 'gemini'].includes(vc.llmProvider)) {
            next.voice.llmProvider = vc.llmProvider;
        }
        if (vc.sttProvider !== undefined && ['groq', 'sarvam'].includes(vc.sttProvider)) {
            next.voice.sttProvider = vc.sttProvider;
        }
        if (vc.groqSttModel !== undefined && ['whisper-large-v3', 'whisper-large-v3-turbo'].includes(vc.groqSttModel)) {
            next.voice.groqSttModel = vc.groqSttModel;
        }
        if (vc.ttsProvider !== undefined && ['cartesia', 'google', 'sarvam'].includes(vc.ttsProvider)) {
            next.voice.ttsProvider = vc.ttsProvider;
        }
        if (vc.cartesiaVoiceId !== undefined) next.voice.cartesiaVoiceId = String(vc.cartesiaVoiceId).trim();
        if (vc.cartesiaLanguage !== undefined) next.voice.cartesiaLanguage = String(vc.cartesiaLanguage).trim() || 'hi';
        if (vc.sarvamSpeaker !== undefined) next.voice.sarvamSpeaker = String(vc.sarvamSpeaker).trim() || 'shubh';
        if (vc.sarvamLanguageCode !== undefined) next.voice.sarvamLanguageCode = String(vc.sarvamLanguageCode).trim() || 'hi-IN';
        if (vc.sarvamPace !== undefined) next.voice.sarvamPace = clampNumber(vc.sarvamPace, 1, 0.5, 2);
    }

    if (incoming.vad && typeof incoming.vad === 'object') {
        const vd = incoming.vad;
        if (vd.silenceMs !== undefined) next.vad.silenceMs = Math.round(clampNumber(vd.silenceMs, 450, 200, 3000));
        if (vd.silenceThreshold !== undefined) next.vad.silenceThreshold = Math.round(clampNumber(vd.silenceThreshold, 200, 50, 3000));
        if (vd.noiseMargin !== undefined) next.vad.noiseMargin = clampNumber(vd.noiseMargin, 2.5, 1.0, 8.0);
        if (vd.confirmChunks !== undefined) next.vad.confirmChunks = Math.round(clampNumber(vd.confirmChunks, 3, 1, 10));
        if (vd.bargeInRmsThreshold !== undefined) next.vad.bargeInRmsThreshold = Math.round(clampNumber(vd.bargeInRmsThreshold, 500, 100, 5000));
        if (vd.bargeInNoiseMargin !== undefined) next.vad.bargeInNoiseMargin = clampNumber(vd.bargeInNoiseMargin, 3.0, 1.0, 8.0);
        if (vd.bargeInConfirmChunks !== undefined) next.vad.bargeInConfirmChunks = Math.round(clampNumber(vd.bargeInConfirmChunks, 3, 1, 10));
    }

    const dir = path.dirname(CONFIG_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');

    cachedConfig = next;
    applyToEnv(next);
    return getPublicConfig();
}

// Initialize env overrides at startup
loadConfig();

module.exports = {
    getConfig,
    getPublicConfig,
    saveConfig,
    CONFIG_PATH
};
