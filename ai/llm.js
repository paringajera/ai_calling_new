/**
 * ai/llm.js
 * LLM provider dispatcher — picks which chat-completion service to use
 * based on LLM_PROVIDER in .env, so a Groq free-tier rate limit mid-call
 * doesn't need a code change to work around.
 *
 *   LLM_PROVIDER=groq      (default) — Groq (openai/gpt-oss-120b)
 *   LLM_PROVIDER=gemini    — Gemini (needs GEMINI_API)
 *
 * Both providers accept/return the same OpenAI-shaped messages/tools/
 * response contract ai/agent.js's CallSession already speaks — swapping
 * providers is invisible to the rest of the codebase. Note: STT
 * (ai/groq.js's transcribeAudio) is NOT part of this switch — it stays on
 * Groq's Whisper regardless, since that's unrelated to LLM rate limits.
 */

const groq = require('./groq');
const gemini = require('./llmGemini');

const PROVIDERS = { groq, gemini };

/**
 * Send chat messages to whichever provider LLM_PROVIDER selects in .env.
 * @param {Array} messages
 * @param {Array} [tools]
 * @returns {Promise<Object>} { role, content, tool_calls? }
 */
function chatCompletion(messages, tools = []) {
    const providerName = (process.env.LLM_PROVIDER || 'groq').toLowerCase();
    const provider = PROVIDERS[providerName];
    if (!provider) {
        throw new Error(`Unknown LLM_PROVIDER "${providerName}" — expected one of: ${Object.keys(PROVIDERS).join(', ')}`);
    }
    return provider.chatCompletion(messages, tools);
}

module.exports = { chatCompletion };
