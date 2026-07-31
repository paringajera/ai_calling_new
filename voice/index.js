/**
 * voice/index.js
 * Main entry point for the Voice module
 * Exports all voice processing components
 */

const { VoiceActivityDetector, calculateRms, mergeInt16Arrays, DEFAULT_VAD_CONFIG } = require('./vad');
const { VoicePipeline } = require('./pipeline');
const {
    MULAW_TO_PCM16,
    mulawDecode,
    mulawEncode,
    pcm16ToMulaw,
    base64MulawToPcm16,
    pcm16ToBase64Mulaw,
    mulawToWav
} = require('./mulaw');

module.exports = {
    // μ-law codec
    MULAW_TO_PCM16,
    mulawDecode,
    mulawEncode,
    pcm16ToMulaw,
    base64MulawToPcm16,
    pcm16ToBase64Mulaw,
    mulawToWav,

    // Voice Activity Detection
    VoiceActivityDetector,
    calculateRms,
    mergeInt16Arrays,
    DEFAULT_VAD_CONFIG,

    // Full End-to-End Pipeline
    VoicePipeline
};
