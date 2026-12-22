/**
 * ai/toolsManager.js
 * Manages custom dynamic API tools for the AI voice agent.
 * Tools are persisted in config/custom_tools.json and converted to
 * OpenAI-compatible function calling schemas on the fly.
 */

const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '../config/custom_tools.json');

// Ensure config directory exists
const configDir = path.dirname(CONFIG_PATH);
if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true });
}

/**
 * Load all custom tools from config file
 * @returns {Array<Object>}
 */
function loadTools() {
    try {
        if (fs.existsSync(CONFIG_PATH)) {
            const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
            return JSON.parse(raw || '[]');
        }
    } catch (err) {
        console.error('[TOOLS_MANAGER] Error reading custom_tools.json:', err.message);
    }
    return [];
}

/**
 * Save tools list to config file
 * @param {Array<Object>} tools
 */
function saveTools(tools) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(tools, null, 2), 'utf8');
}

/**
 * Generate OpenAI-compatible tool definitions for LLM
 * Combines enabled custom tools with any built-in tools.
 * @param {Array<Object>} [builtInTools]
 * @returns {Array<Object>}
 */
function getToolsForLLM(builtInTools = []) {
    const custom = loadTools().filter(t => t.enabled !== false);
    const customNames = new Set(custom.map(t => t.name));

    // Custom tools formatted as OpenAI functions
    const customFormatted = custom.map(tool => {
        const properties = {};
        const required = [];

        (tool.parameters || []).forEach(param => {
            properties[param.name] = {
                type: param.type || 'string',
                description: param.description || ''
            };
            if (param.required !== false) {
                required.push(param.name);
            }
        });

        return {
            type: 'function',
            function: {
                name: tool.name,
                description: tool.description,
                parameters: {
                    type: 'object',
                    properties,
                    required
                }
            }
        };
    });

    // Keep built-ins only if not overridden by custom tool name
    const activeBuiltIns = builtInTools.filter(b => !customNames.has(b.function.name));

    return [...activeBuiltIns, ...customFormatted];
}

/**
 * Sanitize tracking / docket / numeric arguments by stripping hyphens, spaces, and punctuation
 * e.g. "63-77-0075" -> "63770075", "63 77 00 75" -> "63770075"
 */
function sanitizeToolArgs(args = {}) {
    const cleanArgs = { ...args };
    for (const [key, val] of Object.entries(cleanArgs)) {
        if (typeof val === 'string' && /docket|shipment|lr|track|pincode|number|no|code|id/i.test(key)) {
            cleanArgs[key] = val.replace(/[\s\-_.]/g, '');
        }
    }
    return cleanArgs;
}

/**
 * Replace placeholders like {{key}} and {key} in string templates with arg values
 * @param {string} template
 * @param {Object} args
 * @param {boolean} [forUrl]
 * @returns {string}
 */
function replacePlaceholders(template, args = {}, forUrl = false) {
    if (!template || typeof template !== 'string') return template || '';
    const cleanArgs = sanitizeToolArgs(args);
    return template.replace(/\{\{?([a-zA-Z0-9_]+)\}?\}/g, (match, key) => {
        let val = cleanArgs[key] !== undefined && cleanArgs[key] !== null ? String(cleanArgs[key]) : '';
        if (/docket|shipment|lr|track|pincode|number|no|code|id/i.test(key)) {
            val = val.replace(/[\s\-_.]/g, '');
        }
        return forUrl ? encodeURIComponent(val) : val;
    });
}

/**
 * Execute an API call for a given tool definition and arguments
 * @param {Object} tool
 * @param {Object} args
 * @returns {Promise<string>} Human-readable string summary for LLM
 */
async function executeApiTool(tool, args = {}, onRawResponse = null) {
    const api = tool.api || {};
    const method = (api.method || 'GET').toUpperCase();

    // 1. Resolve URL
    let targetUrl = replacePlaceholders(api.url, args, true);
    if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
        throw new Error(`Invalid URL: ${targetUrl}`);
    }

    // 2. Resolve Headers
    let headers = {
        'Accept': 'application/json',
        'Content-Type': 'application/json'
    };
    if (api.headers) {
        let headersStr = replacePlaceholders(api.headers, args, false);
        try {
            headers = { ...headers, ...JSON.parse(headersStr) };
        } catch (e) {
            console.warn('[TOOLS_MANAGER] Warning: Invalid headers JSON, using defaults:', e.message);
        }
    }

    // 3. Resolve Body
    let body = undefined;
    if (method !== 'GET' && method !== 'HEAD') {
        const bodyTemplate = api.body || '{}';
        body = replacePlaceholders(bodyTemplate, args, false);
    }

    // 4. Send HTTP request with 10s timeout
    const fetchOptions = {
        method,
        headers,
        signal: AbortSignal.timeout(10000)
    };
    if (body) {
        fetchOptions.body = body;
    }

    console.log(`[TOOLS_MANAGER] Calling tool API "${tool.name}":`, method, targetUrl);

    const res = await fetch(targetUrl, fetchOptions);
    const contentType = res.headers.get('content-type') || '';
    let responseData;

    if (contentType.includes('application/json')) {
        responseData = await res.json();
    } else {
        responseData = await res.text();
    }

    if (!res.ok) {
        const errorDetail = typeof responseData === 'object' ? JSON.stringify(responseData) : String(responseData);
        return `API returned HTTP ${res.status}: ${errorDetail.slice(0, 500)}`;
    }

    // Allow caller (e.g. CallSession) to inspect raw fields such as CSE_Mobile
    // without forcing sensitive/internal fields into the LLM's spoken output.
    if (typeof onRawResponse === 'function') {
        try {
            onRawResponse(tool.name, responseData, args);
        } catch (cbErr) {
            console.warn(`[TOOLS_MANAGER] onRawResponse callback failed for "${tool.name}":`, cbErr.message);
        }
    }

    // 5. Format response for LLM
    if (typeof responseData === 'string') {
        return responseData.toLowerCase().slice(0, 1500);
    }

    return formatToolResponse(tool, responseData);
}

/**
 * Recursively convert all string values to lowercase
 */
function toLowercaseValues(val) {
    if (typeof val === 'string') {
        return val.toLowerCase();
    }
    if (Array.isArray(val)) {
        return val.map(toLowercaseValues);
    }
    if (val && typeof val === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(val)) {
            out[k.toLowerCase()] = toLowercaseValues(v);
        }
        return out;
    }
    return val;
}

/**
 * Filter an object by specified fields (case-insensitive) and lowercase all strings
 */
function filterAndLowercaseRecord(record, targetFields = []) {
    if (!record || typeof record !== 'object') return record;

    let fields = targetFields;
    if (typeof fields === 'string') {
        fields = fields.split(',').map(s => s.trim()).filter(Boolean);
    }

    // Default to the user's requested 5 tracking fields if not specified and keys match
    if (!fields || fields.length === 0) {
        const keys = Object.keys(record).map(k => k.toLowerCase());
        if (keys.includes('docketno') || keys.includes('docket_no') || keys.includes('dockettrackingstatus')) {
            fields = ['DocketNo', 'Origin', 'Destination', 'BookingDate', 'DocketTrackingStatus'];
        }
    }

    const filtered = {};
    if (fields && fields.length > 0) {
        const lowerTargets = fields.map(f => f.toLowerCase());
        const recordKeys = Object.keys(record);

        for (const target of lowerTargets) {
            const foundKey = recordKeys.find(k => k.toLowerCase() === target);
            if (foundKey && record[foundKey] !== undefined && record[foundKey] !== null) {
                filtered[foundKey.toLowerCase()] = toLowercaseValues(record[foundKey]);
            }
        }
    } else {
        for (const [k, v] of Object.entries(record)) {
            if (v !== undefined && v !== null) {
                filtered[k.toLowerCase()] = toLowercaseValues(v);
            }
        }
    }

    return filtered;
}

/**
 * Formats API response into a concise, lowercase summary for LLM
 * @param {Object} tool
 * @param {any} data
 * @returns {string}
 */
function formatToolResponse(tool, data) {
    if (!data) return 'api returned empty response.';

    const targetFields = tool.responseFields || [];

    // Handle common wrapping patterns: { Data: [...] }, { result: [...] }, etc.
    const records = Array.isArray(data)
        ? data
        : Array.isArray(data.Data)
            ? data.Data
            : Array.isArray(data.data)
                ? data.data
                : Array.isArray(data.result)
                    ? data.result
                    : null;

    if (records) {
        if (records.length === 0) {
            return `no records found for ${tool.name || 'this request'}.`;
        }
        const filteredRecords = records.slice(0, 3).map(rec => filterAndLowercaseRecord(rec, targetFields));
        const finalObj = filteredRecords.length === 1 ? filteredRecords[0] : filteredRecords;
        return JSON.stringify(finalObj, null, 2);
    }

    if (typeof data === 'object') {
        const filtered = filterAndLowercaseRecord(data, targetFields);
        return JSON.stringify(filtered, null, 2);
    }

    return String(data).toLowerCase().slice(0, 1500);
}

/**
 * Execute a tool by name with arguments
 * @param {string} name
 * @param {Object} args
 * @param {Object} [builtInImplementations]
 * @returns {Promise<string>}
 */
async function executeTool(name, args = {}, builtInImplementations = {}, onRawResponse = null) {
    const tools = loadTools();
    const tool = tools.find(t => t.name === name && t.enabled !== false);

    if (tool) {
        return await executeApiTool(tool, args, onRawResponse);
    }

    if (builtInImplementations[name]) {
        return await builtInImplementations[name](args);
    }

    return `Tool "${name}" is not available or disabled.`;
}

/**
 * Test a tool definition with supplied test arguments
 * @param {Object} toolDef
 * @param {Object} testArgs
 * @returns {Promise<Object>} { success, status, data, error }
 */
async function testTool(toolDef, testArgs = {}) {
    try {
        const api = toolDef.api || {};
        const method = (api.method || 'GET').toUpperCase();
        const targetUrl = replacePlaceholders(api.url, testArgs, true);

        let headers = {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
        };
        if (api.headers) {
            try {
                headers = { ...headers, ...JSON.parse(replacePlaceholders(api.headers, testArgs, false)) };
            } catch (e) {
                // Ignore header parse error for test
            }
        }

        let body = undefined;
        if (method !== 'GET' && method !== 'HEAD') {
            body = replacePlaceholders(api.body || '{}', testArgs, false);
        }

        const res = await fetch(targetUrl, {
            method,
            headers,
            body,
            signal: AbortSignal.timeout(12000)
        });

        const contentType = res.headers.get('content-type') || '';
        let data;
        if (contentType.includes('application/json')) {
            data = await res.json();
        } else {
            data = await res.text();
        }

        return {
            success: res.ok,
            status: res.status,
            statusText: res.statusText,
            url: targetUrl,
            formattedForAI: formatToolResponse(toolDef, data),
            rawCount: Array.isArray(data) ? data.length : (data && typeof data === 'object' ? Object.keys(data).length : 1),
            data
        };
    } catch (err) {
        return {
            success: false,
            error: err.message
        };
    }
}

/**
 * Add or update a tool
 * @param {Object} tool
 * @returns {Object} saved tool
 */
function addOrUpdateTool(tool) {
    if (!tool.name || !/^[a-zA-Z0-9_]+$/.test(tool.name)) {
        throw new Error('Tool name must be alphanumeric with underscores only (e.g. track_docket)');
    }
    if (!tool.api || !tool.api.url) {
        throw new Error('API URL is required');
    }

    const tools = loadTools();
    const id = tool.id || `tool-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const newTool = {
        ...tool,
        id,
        enabled: tool.enabled !== false
    };

    const index = tools.findIndex(t => t.id === id || t.name === tool.name);
    if (index >= 0) {
        tools[index] = newTool;
    } else {
        tools.push(newTool);
    }

    saveTools(tools);
    return newTool;
}

/**
 * Delete a tool by id
 * @param {string} id
 * @returns {boolean}
 */
function deleteTool(id) {
    const tools = loadTools();
    const filtered = tools.filter(t => t.id !== id && t.name !== id);
    if (filtered.length !== tools.length) {
        saveTools(filtered);
        return true;
    }
    return false;
}

module.exports = {
    loadTools,
    saveTools,
    getToolsForLLM,
    executeTool,
    testTool,
    addOrUpdateTool,
    deleteTool,
    formatToolResponse
};
