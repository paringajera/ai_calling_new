/**
 * ai/llmGemini.js
 * Gemini LLM provider — a fallback for when Groq's free-tier rate limit
 * (tokens/minute) gets hit mid-call. Translates between the OpenAI-shaped
 * messages/tools/response contract the rest of the codebase uses
 * (ai/agent.js's CallSession, via the ai/llm.js dispatcher) and Gemini's
 * native chat + function-calling format, so agent.js never needs to know
 * which provider actually answered.
 */

const { GoogleGenerativeAI } = require('@google/generative-ai');

const DEFAULT_MODEL = 'gemini-2.5-flash';

/**
 * Convert OpenAI-format tool definitions into Gemini's functionDeclarations
 * shape. Parameter schemas are passed through as-is — Gemini's SchemaType
 * enum values are the same lowercase strings ("object", "string", ...) as
 * the JSON-schema style already used in ai/agent.js's TOOLS.
 * @param {Array} tools
 * @returns {Array|undefined}
 */
function toGeminiTools(tools) {
    if (!tools || !tools.length) return undefined;
    return [{
        functionDeclarations: tools.map(t => ({
            name: t.function.name,
            description: t.function.description,
            parameters: t.function.parameters
        }))
    }];
}

function safeParseJson(str) {
    try { return JSON.parse(str || '{}'); } catch (e) { return {}; }
}

/**
 * Convert the OpenAI-shaped message history into Gemini's
 * { systemInstruction, contents } shape.
 * @param {Array} messages
 * @returns {{ systemInstruction: string|undefined, contents: Array }}
 */
function toGeminiContents(messages) {
    const systemMsg = messages.find(m => m.role === 'system');
    const contents = [];
    const toolCallNames = new Map(); // tool_call_id -> function name, for functionResponse lookups

    for (const m of messages) {
        if (m.role === 'system') continue;

        if (m.role === 'user') {
            contents.push({ role: 'user', parts: [{ text: m.content || '' }] });
        } else if (m.role === 'assistant') {
            if (m.tool_calls && m.tool_calls.length) {
                for (const tc of m.tool_calls) toolCallNames.set(tc.id, tc.function.name);
                contents.push({
                    role: 'model',
                    parts: m.tool_calls.map(tc => ({
                        functionCall: { name: tc.function.name, args: safeParseJson(tc.function.arguments) }
                    }))
                });
            } else {
                contents.push({ role: 'model', parts: [{ text: m.content || '' }] });
            }
        } else if (m.role === 'tool') {
            const name = toolCallNames.get(m.tool_call_id) || 'unknown_function';
            contents.push({
                role: 'function',
                parts: [{ functionResponse: { name, response: { result: m.content } } }]
            });
        }
    }

    return { systemInstruction: systemMsg ? systemMsg.content : undefined, contents };
}

/**
 * Convert a Gemini response back into the OpenAI-shaped message the rest of
 * the codebase expects.
 * @param {Object} result - Gemini SDK GenerateContentResult
 * @returns {{ role: string, content: string|null, tool_calls?: Array }}
 */
function fromGeminiResponse(result) {
    const response = result.response;
    const calls = response.functionCalls ? response.functionCalls() : null;

    if (calls && calls.length) {
        return {
            role: 'assistant',
            content: null,
            tool_calls: calls.map((c, i) => ({
                id: `gemini_${Date.now()}_${i}`,
                type: 'function',
                function: { name: c.name, arguments: JSON.stringify(c.args || {}) }
            }))
        };
    }

    return { role: 'assistant', content: response.text() };
}

/**
 * Send chat messages to Gemini and get a response, in the same OpenAI-shaped
 * contract as ai/groq.js's chatCompletion — a drop-in fallback provider.
 * @param {Array}  messages  - OpenAI-format chat message array
 * @param {Array}  [tools]   - OpenAI-format tool definitions
 * @param {string} [modelName]
 * @returns {Promise<Object>} { role, content, tool_calls? }
 */
async function chatCompletion(messages, tools = [], modelName = DEFAULT_MODEL) {
    const apiKey = process.env.GEMINI_API;
    if (!apiKey) throw new Error('GEMINI_API is not set in .env');

    const genAI = new GoogleGenerativeAI(apiKey);
    const { systemInstruction, contents } = toGeminiContents(messages);
    const geminiTools = toGeminiTools(tools);

    const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction,
        tools: geminiTools
    });

    try {
        const result = await model.generateContent({ contents });
        return fromGeminiResponse(result);
    } catch (e) {
        throw new Error('Gemini LLM failed: ' + e.message);
    }
}

module.exports = { chatCompletion };
