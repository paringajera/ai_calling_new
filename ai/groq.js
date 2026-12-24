/**
 * ai/groq.js
 * Groq API integration — Whisper Large v3 Turbo STT + Llama 3.3 LLM
 * OpenAI-compatible REST endpoints on Groq's LPU inference (sub-second latency).
 */

const https = require('https');
const FormData = require('form-data');
const { runWithKeyPool, createHttpError } = require('./apiKeyPool');

const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 10 });
const GROQ_STT_MODEL_DEFAULT = 'whisper-large-v3';
// Llama models occasionally fall back to their own native tool-call syntax
// (<function=name>{args}</function>) instead of Groq's structured tool_calls
// field — either leaked into spoken content or rejected outright as a 400
// "tool_use_failed" error. gpt-oss is OpenAI's own model, natively trained on
// the exact tool-calling format this API uses, and was reliable across
// repeated stress testing where llama-3.3-70b-versatile was not.
const GROQ_LLM_MODEL = 'openai/gpt-oss-120b';
// const GROQ_LLM_MODEL = 'llama-3.1-8b-instant';

// ─── Groq Whisper Speech-to-Text ──────────────────────────────────────────────

/**
 * Transcribe audio buffer using Groq's Whisper Large v3 Turbo endpoint.
 * @param {Buffer} audioBuffer  - Raw audio bytes
 * @param {string} mimeType     - MIME type of the audio (e.g. 'audio/wav')
 * @param {string} language     - ISO-639-1 language hint (e.g. 'hi')
 * @returns {Promise<string>}   - Transcribed text
 */
function transcribeAudio(audioBuffer, mimeType = 'audio/wav', language = 'hi') {
    const sttModel = (process.env.GROQ_STT_MODEL || GROQ_STT_MODEL_DEFAULT).trim();

    return runWithKeyPool('GROQ_API_KEY', 'Groq STT', (apiKey) => {
        // Fresh FormData per attempt because a piped stream cannot be reused on retry
        const form = new FormData();
        form.append('file', audioBuffer, { filename: 'audio.wav', contentType: mimeType });
        form.append('model', sttModel);
        form.append('language', language);
        form.append('temperature', '0');
        form.append('response_format', 'json');

        return new Promise((resolve, reject) => {
            const req = https.request({
                hostname: 'api.groq.com',
                path: '/openai/v1/audio/transcriptions',
                method: 'POST',
                agent: httpsAgent,
                headers: { ...form.getHeaders(), 'Authorization': `Bearer ${apiKey}` }
            }, (res) => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => {
                    const body = Buffer.concat(chunks).toString('utf8');
                    try {
                        if (res.statusCode !== 200) {
                            return reject(createHttpError(
                                `Groq STT API error ${res.statusCode}: ${body}`,
                                res.statusCode,
                                res.headers['retry-after']
                            ));
                        }
                        const data = JSON.parse(body);
                        resolve((data.text || '').trim());
                    } catch (e) {
                        reject(new Error('Failed to parse Groq STT response: ' + e.message));
                    }
                });
            });

            req.on('error', reject);
            form.pipe(req);
        });
    });
}

// ─── Groq LLM Chat Completion ─────────────────────────────────────────────────

/**
 * Parse Llama's native tool-call tag syntax out of raw text, as a fallback
 * for when a model emits `<function=name>{args}</function>` (or minor
 * variants — the exact separator/closing tag is inconsistent since this is
 * hallucinated/malformed output, not a real spec) instead of Groq's proper
 * structured tool_calls field. Used both on leaked `content` and on the
 * `failed_generation` field of a Groq 400 "tool_use_failed" error, so a real
 * tool call can still be attempted rather than reading raw markup aloud or
 * going silent on that turn.
 * @param {string} text
 * @returns {Array|null} OpenAI-shaped tool_calls array, or null if no match
 */
function extractLeakedToolCalls(text) {
    if (!text) return null;

    const regex = /<function\s*=\s*([a-zA-Z_]\w*)\s*[=\s]\s*(\{[\s\S]*?\})\s*<\/?\s*function\s*>?/g;
    const calls = [];
    let match;
    let i = 0;
    while ((match = regex.exec(text)) !== null) {
        const [, name, argsJson] = match;
        try {
            JSON.parse(argsJson); // validate before accepting — skip if not real JSON
            calls.push({ id: `leaked_${Date.now()}_${i++}`, type: 'function', function: { name, arguments: argsJson } });
        } catch (e) {
            // not parseable JSON — skip this match
        }
    }
    return calls.length ? calls : null;
}

/**
 * Send chat messages to Groq's chat endpoint and get a response.
 * @param {Array}  messages  - OpenAI-format chat message array
 * @param {Array}  tools     - Optional tool definitions array (OpenAI tool schema)
 * @param {string} modelName - Model name override
 * @returns {Promise<Object>} - Response message { role, content, tool_calls? }
 */
function chatCompletion(messages, tools = [], modelName = process.env.GROQ_LLM_MODEL || GROQ_LLM_MODEL) {
    const bodyObj = {
        model: modelName,
        messages,
        ...(tools && tools.length ? { tools, tool_choice: 'auto' } : {})
    };
    // Lower hidden thinking overhead on gpt-oss reasoning models for faster live voice turns
    if (/gpt-oss/i.test(modelName)) {
        bodyObj.reasoning_effort = process.env.GROQ_REASONING_EFFORT || 'low';
    }
    const payload = JSON.stringify(bodyObj);

    return runWithKeyPool('GROQ_API_KEY', 'Groq LLM', (apiKey) => {
        return new Promise((resolve, reject) => {
            const req = https.request({
                hostname: 'api.groq.com',
                path: '/openai/v1/chat/completions',
                method: 'POST',
                agent: httpsAgent,
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(payload),
                    'Authorization': `Bearer ${apiKey}`
                }
            }, (res) => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => {
                    const body = Buffer.concat(chunks).toString('utf8');
                    try {
                        if (res.statusCode !== 200) {
                            // Self-heal Groq's own "tool_use_failed" validation error: the
                            // model's malformed attempt is preserved in failed_generation —
                            // recover it into a proper tool call instead of erroring the turn
                            // out into dead silence.
                            try {
                                const errData = JSON.parse(body);
                                const failedGen = errData.error && errData.error.failed_generation;
                                const calls = failedGen ? extractLeakedToolCalls(failedGen) : null;
                                if (calls) {
                                    return resolve({ role: 'assistant', content: null, tool_calls: calls });
                                }
                            } catch (e) {
                                // fall through to generic error below
                            }
                            return reject(createHttpError(
                                `Groq LLM API error ${res.statusCode}: ${body}`,
                                res.statusCode,
                                res.headers['retry-after']
                            ));
                        }

                        const data = JSON.parse(body);
                        const message = data.choices[0].message;

                        // Self-heal a leaked tool-call tag inside a normal 200 response's
                        // content, so it never gets spoken aloud verbatim.
                        if (!message.tool_calls && message.content) {
                            const calls = extractLeakedToolCalls(message.content);
                            if (calls) {
                                return resolve({ role: 'assistant', content: null, tool_calls: calls });
                            }
                        }

                        resolve(message);
                    } catch (e) {
                        reject(new Error('Failed to parse Groq LLM response: ' + e.message));
                    }
                });
            });

            req.on('error', reject);
            req.write(payload);
            req.end();
        });
    });
}

module.exports = { transcribeAudio, chatCompletion, extractLeakedToolCalls };
