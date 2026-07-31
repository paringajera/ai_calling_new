/**
 * ai/index.js
 * Main entry point for the AI module
 * Exports all AI components for use in index.js
 */

const { transcribeAudio, chatCompletion } = require('./groq');
const { synthesizeSpeech, selectVoice } = require('./tts');
const { CallSession, SYSTEM_PROMPT, TOOLS, findPincode, trackShipment } = require('./agent');

module.exports = {
    // STT: Whisper via Groq
    transcribeAudio,

    // LLM: LLaMA via Groq
    chatCompletion,

    // TTS: Google Cloud Text-to-Speech
    synthesizeSpeech,
    selectVoice,

    // AI Agent Orchestrator
    CallSession,
    SYSTEM_PROMPT,
    TOOLS,
    findPincode,
    trackShipment
};
