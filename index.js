require('dotenv').config();
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const { VoicePipeline } = require('./voice');
const { startLiveKitBot, mintToken } = require('./voice/livekitBot');
const { clickToCall } = require('./voice/smartflo');
const pendingCallContext = require('./voice/pendingCallContext');
const callLogger = require('./logs/callLogger');
const auth = require('./auth/session');
const toolsManager = require('./ai/toolsManager');
// Map of active telephony call sessions: streamSid -> { ws, callSid, from, to, direction }
const activeCalls = new Map();

// Set of connected dashboard browser clients
const dashboardClients = new Set();

/**
 * Create a fresh LiveKit room, join Dimple into it as a bot, and mint a
 * browser access token for a WebRTC "web call" — a separate voice channel
 * from the telephony pipeline above, reusing the same VoicePipeline.
 */
async function handleLiveKitConnect(req, res, parsedUrl) {
    try {
        const callerName = (parsedUrl.query.name || 'Web Caller').toString().slice(0, 64);
        const roomName = `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        const identity = `caller-${Math.random().toString(36).slice(2, 10)}`;

        await startLiveKitBot(roomName, callerName);
        const token = await mintToken(identity, roomName, { name: callerName });

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, url: process.env.LIVEKIT_URL, token, roomName }));
    } catch (err) {
        console.error('[LIVEKIT] Failed to start web call:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
    }
}

const MAX_CONTEXT_DATA_LENGTH = 4000;

/**
 * GET /api/click-to-call?customer_number=9909369456&call_timeout=120&data=...
 * Triggers a real outbound call via Tata Smartflo: rings this account's own
 * caller_id number first, then bridges to customer_number once answered.
 * `data`, when non-empty, rides along into that specific call's system
 * prompt once the telephony WSS stream connects (see pendingCallContext.js).
 */
async function handleClickToCall(req, res, parsedUrl) {
    try {
        const customerNumberRaw = (parsedUrl.query.customer_number || '').toString().trim();
        const customerNumber = customerNumberRaw.replace(/^\+/, '');

        if (!customerNumber) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'customer_number is required' }));
        }
        if (!/^\d{7,15}$/.test(customerNumber)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'customer_number must be digits only (with country code), 7-15 digits' }));
        }

        let callTimeout = 120;
        if (parsedUrl.query.call_timeout !== undefined) {
            callTimeout = parseInt(parsedUrl.query.call_timeout, 10);
            if (!Number.isFinite(callTimeout) || callTimeout <= 0 || callTimeout > 3600) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: 'call_timeout must be a positive number of seconds (max 3600)' }));
            }
        }

        // Optional — skipped entirely when null/empty, per spec
        const contextData = (parsedUrl.query.data || '').toString().trim();
        if (contextData) {
            pendingCallContext.set(customerNumber, contextData.slice(0, MAX_CONTEXT_DATA_LENGTH));
        }

        const result = await clickToCall({ customerNumber, callTimeout });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, result }));
    } catch (err) {
        console.error('[SMARTFLO] click-to-call failed:', err.message);
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
    }
}

async function handleGetPrompt(req, res) {
    try {
        const promptPath = path.join(__dirname, 'prompt', 'system_prompt.txt');
        let promptContent = '';
        if (fs.existsSync(promptPath)) {
            promptContent = fs.readFileSync(promptPath, 'utf8');
        } else {
            const { SYSTEM_PROMPT } = require('./ai/agent');
            promptContent = SYSTEM_PROMPT;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, prompt: promptContent }));
    } catch (err) {
        console.error('[PROMPT] Failed to get prompt:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
    }
}

async function handleUpdatePrompt(req, res) {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
        try {
            const body = Buffer.concat(chunks).toString('utf8');
            const data = JSON.parse(body);
            if (data.prompt === undefined) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: 'prompt is required' }));
            }
            
            const promptDir = path.join(__dirname, 'prompt');
            if (!fs.existsSync(promptDir)) {
                fs.mkdirSync(promptDir, { recursive: true });
            }
            const promptPath = path.join(promptDir, 'system_prompt.txt');
            fs.writeFileSync(promptPath, data.prompt, 'utf8');
            
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true }));
        } catch (err) {
            console.error('[PROMPT] Failed to update prompt:', err.message);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: err.message }));
        }
    });
}

function handleGetTools(req, res) {
    try {
        const tools = toolsManager.loadTools();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, tools }));
    } catch (err) {
        console.error('[TOOLS] Failed to get tools:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
    }
}

function handleSaveTool(req, res) {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
        try {
            const body = Buffer.concat(chunks).toString('utf8');
            const data = JSON.parse(body || '{}');
            const saved = toolsManager.addOrUpdateTool(data);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, tool: saved }));
        } catch (err) {
            console.error('[TOOLS] Failed to save tool:', err.message);
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: err.message }));
        }
    });
}

function handleDeleteTool(req, res, parsedUrl) {
    try {
        const id = (parsedUrl.query.id || '').toString().trim();
        if (!id) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'id parameter is required' }));
        }
        const deleted = toolsManager.deleteTool(id);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: deleted }));
    } catch (err) {
        console.error('[TOOLS] Failed to delete tool:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
    }
}

function handleTestTool(req, res) {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', async () => {
        try {
            const body = Buffer.concat(chunks).toString('utf8');
            const { tool, testArgs } = JSON.parse(body || '{}');
            if (!tool) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: 'tool object is required' }));
            }
            const result = await toolsManager.testTool(tool, testArgs || {});
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(result));
        } catch (err) {
            console.error('[TOOLS] Failed to test tool:', err.message);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: err.message }));
        }
    });
}

async function handleCallHistory(req, res, parsedUrl) {
    try {
        const dateParam = (parsedUrl.query.date || '').toString();
        const dKey = callLogger.DATE_KEY_RE.test(dateParam) ? dateParam : callLogger.dateKey(new Date());
        const calls = await callLogger.getCallHistory(dKey);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, date: dKey, calls }));
    } catch (err) {
        console.error('[CALL HISTORY] Failed to load call history:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
    }
}

async function handleCallHistorySummary(req, res, parsedUrl) {
    try {
        const dateParam = (parsedUrl.query.date || '').toString();
        const dKey = callLogger.DATE_KEY_RE.test(dateParam) ? dateParam : callLogger.dateKey(new Date());
        const prevKey = callLogger.previousDateKey(dKey);

        const [today, previous] = await Promise.all([
            callLogger.getDailySummary(dKey),
            callLogger.getDailySummary(prevKey)
        ]);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            success: true,
            date: dKey,
            previousDate: prevKey,
            activeCallsCount: activeCalls.size,
            today,
            previous
        }));
    } catch (err) {
        console.error('[CALL HISTORY] Failed to build summary:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
    }
}

function handleLogin(req, res) {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const ip = req.socket.remoteAddress || 'unknown';

        if (auth.isLockedOut(ip)) {
            res.writeHead(429, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'Too many failed attempts. Try again in a few minutes.' }));
        }

        try {
            const data = JSON.parse(body || '{}');
            if (auth.checkCredentials(data.username, data.password)) {
                auth.clearFailedAttempts(ip);
                const token = auth.createSession();
                res.writeHead(200, {
                    'Content-Type': 'application/json',
                    'Set-Cookie': `session=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${Math.floor(auth.SESSION_TTL_MS / 1000)}`
                });
                res.end(JSON.stringify({ success: true }));
            } else {
                auth.recordFailedAttempt(ip);
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, error: 'Invalid username or password' }));
            }
        } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Invalid request' }));
        }
    });
}

function handleLogout(req, res) {
    const cookies = auth.parseCookies(req.headers.cookie);
    auth.destroySession(cookies.session);
    res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'session=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0'
    });
    res.end(JSON.stringify({ success: true }));
}

function isAuthenticated(req) {
    const cookies = auth.parseCookies(req.headers.cookie);
    return auth.isValidSession(cookies.session);
}

async function handleCallHistoryDates(req, res) {
    try {
        const dates = callLogger.getAvailableDates();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, dates }));
    } catch (err) {
        console.error('[CALL HISTORY] Failed to list available dates:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
    }
}

/**
 * GET /api/call-history/latest?date=YYYY-MM-DD
 * Returns the call log's row content as JSON (no file download) — the same
 * shape as /api/call-history, but defaults to the most recent day that has
 * a log file when `date` is omitted/invalid, instead of requiring one.
 */
async function handleLatestCallHistory(req, res, parsedUrl) {
    try {
        const dateParam = (parsedUrl.query.date || '').toString();
        let dKey = dateParam;

        if (!callLogger.DATE_KEY_RE.test(dKey)) {
            const dates = callLogger.getAvailableDates(); // newest first
            dKey = dates.length > 0 ? dates[0] : callLogger.dateKey(new Date());
        }

        const calls = await callLogger.getCallHistory(dKey);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, date: dKey, calls }));
    } catch (err) {
        console.error('[CALL HISTORY] Failed to load latest call history:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
    }
}

const PROTECTED_PAGES = new Set(['/', '/index.html', '/control-panel.html']);
// Callable from outside the project (scripts, other services, webhooks) with
// no login — deliberately excluded from the session-cookie gate below.
const PUBLIC_API_PATHS = new Set(['/api/click-to-call', '/api/call-history/latest']);

// Create an HTTP server to serve static files for the Web Dashboard & API status
const server = http.createServer((req, res) => {
    const parsedUrl = url.parse(req.url, true);

    // Login/logout must stay reachable without a session
    if (parsedUrl.pathname === '/api/login' && req.method === 'POST') {
        return handleLogin(req, res);
    }
    if (parsedUrl.pathname === '/api/logout' && req.method === 'POST') {
        return handleLogout(req, res);
    }

    const authed = isAuthenticated(req);
    if (!authed) {
        // Real dashboard pages redirect to login; everything under /api/
        // (and /status) gets a 401 instead of leaking data to a bare fetch.
        if (PROTECTED_PAGES.has(parsedUrl.pathname)) {
            res.writeHead(302, { Location: '/login.html' });
            return res.end();
        }
        if (!PUBLIC_API_PATHS.has(parsedUrl.pathname) && (parsedUrl.pathname.startsWith('/api/') || parsedUrl.pathname === '/status')) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'Not authenticated' }));
        }
    }

    if (parsedUrl.pathname === '/api/livekit/connect') {
        return handleLiveKitConnect(req, res, parsedUrl);
    }

    if (parsedUrl.pathname === '/api/click-to-call' && req.method === 'GET') {
        return handleClickToCall(req, res, parsedUrl);
    }

    if (parsedUrl.pathname === '/api/call-history/summary') {
        return handleCallHistorySummary(req, res, parsedUrl);
    }

    if (parsedUrl.pathname === '/api/call-history/dates') {
        return handleCallHistoryDates(req, res);
    }

    if (parsedUrl.pathname === '/api/call-history/latest') {
        return handleLatestCallHistory(req, res, parsedUrl);
    }

    if (parsedUrl.pathname === '/api/call-history') {
        return handleCallHistory(req, res, parsedUrl);
    }

    if (parsedUrl.pathname === '/api/prompt') {
        if (req.method === 'GET') {
            return handleGetPrompt(req, res);
        } else if (req.method === 'POST') {
            return handleUpdatePrompt(req, res);
        }
    }

    if (parsedUrl.pathname === '/api/tools') {
        if (req.method === 'GET') {
            return handleGetTools(req, res);
        } else if (req.method === 'POST') {
            return handleSaveTool(req, res);
        } else if (req.method === 'DELETE') {
            return handleDeleteTool(req, res, parsedUrl);
        }
    }

    if (parsedUrl.pathname === '/api/tools/test' && req.method === 'POST') {
        return handleTestTool(req, res);
    }

    let filePath = path.join(__dirname, 'public', parsedUrl.pathname === '/' ? 'index.html' : parsedUrl.pathname);

    // Security check: restrict paths inside public folder
    if (!filePath.startsWith(path.join(__dirname, 'public'))) {
        res.writeHead(403);
        return res.end('Forbidden');
    }

    fs.stat(filePath, (err, stats) => {
        if (err || !stats.isFile()) {
            // API Status endpoint fallback
            if (parsedUrl.pathname === '/status') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    success: true,
                    activeCallsCount: activeCalls.size,
                    dashboardClientsCount: dashboardClients.size
                }));
            }
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            return res.end('404 Not Found');
        }

        const ext = path.extname(filePath);
        const mimeTypes = {
            '.html': 'text/html',
            '.js': 'application/javascript',
            '.css': 'text/css',
            '.json': 'application/json',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.ico': 'image/x-icon'
        };

        const contentType = mimeTypes[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        fs.createReadStream(filePath).pipe(res);
    });
});

// Attach the WebSocket server to the HTTP server
const wss = new WebSocket.Server({ server });

wss.on('connection', (ws, req) => {
    const parsedUrl = url.parse(req.url, true);
    const clientType = parsedUrl.query.clientType;

    if (clientType === 'dashboard') {
        // --- BROWSER DASHBOARD CLIENT ---
        // Telephony connections (below) come from the telephony provider
        // server-to-server and never carry a browser session cookie, so only
        // this branch is gated — checked here rather than at the HTTP upgrade
        // so the browser's Cookie header (sent automatically on same-origin
        // WS upgrades) can be read the same way as any other request.
        const cookies = auth.parseCookies(req.headers.cookie);
        if (!auth.isValidSession(cookies.session)) {
            console.log('[DASHBOARD] Rejected WS connection — no valid session');
            ws.close(4401, 'Unauthorized');
            return;
        }

        console.log('\n[DASHBOARD] Web browser client connected');
        dashboardClients.add(ws);

        // Send current active call state to newly connected dashboard
        const firstActiveCall = activeCalls.values().next().value;
        if (firstActiveCall) {
            ws.send(JSON.stringify({
                type: 'STATUS',
                activeCall: {
                    streamSid: firstActiveCall.streamSid,
                    callSid: firstActiveCall.callSid,
                    from: firstActiveCall.from,
                    to: firstActiveCall.to,
                    direction: firstActiveCall.direction
                }
            }));
        } else {
            ws.send(JSON.stringify({ type: 'STATUS', activeCall: null }));
        }

        ws.on('message', (message) => {
            try {
                const data = JSON.parse(message);
                if (data.type === 'SEND_AUDIO' && data.streamSid && data.payload) {
                    // Send audio from dashboard to the active telephony call stream
                    const targetCall = activeCalls.get(data.streamSid);
                    if (targetCall && targetCall.ws.readyState === WebSocket.OPEN) {
                        const mediaResponseMessage = {
                            event: 'media',
                            streamSid: data.streamSid,
                            media: {
                                payload: data.payload
                            }
                        };
                        targetCall.ws.send(JSON.stringify(mediaResponseMessage));
                    }
                }
            } catch (err) {
                console.error('[DASHBOARD] Error processing message:', err);
            }
        });

        ws.on('close', () => {
            console.log('[DASHBOARD] Web browser client disconnected');
            dashboardClients.delete(ws);
        });

        return;
    }

    // --- TELEPHONY MEDIA STREAM CLIENT ---
    console.log('\n--- NEW TELEPHONY CLIENT CONNECTED ---');

    let currentStreamSid = null;
    let aiPipeline = null;

    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);

            switch (data.event) {
                case 'connected':
                    console.log('[EVENT] Handshake received: Connected event acknowledged.');
                    break;

                case 'start':
                    currentStreamSid = data.streamSid;
                    const callDetails = {
                        ws: ws,
                        streamSid: currentStreamSid,
                        callSid: data.start.callSid,
                        from: data.start.from,
                        to: data.start.to,
                        direction: data.start.direction,
                        startTime: new Date(),
                        transcript: []
                    };
                    activeCalls.set(currentStreamSid, callDetails);

                    console.log(`[EVENT] Stream started! SID: ${currentStreamSid}`);
                    console.log(`        Call SID : ${data.start.callSid}`);
                    console.log(`        From     : ${data.start.from}`);
                    console.log(`        To       : ${data.start.to}`);

                    // A click-to-call trigger for this number may have left
                    // extra context waiting — try both legs since which side
                    // is "the customer" isn't guaranteed by the platform.
                    const extraContext = pendingCallContext.take(data.start.to) || pendingCallContext.take(data.start.from);
                    if (extraContext) {
                        console.log(`[EVENT] Applying click-to-call context to this call's system prompt`);
                    }

                    // Initialize AI Pipeline
                    aiPipeline = new VoicePipeline(
                        { callSid: data.start.callSid, from: data.start.from, to: data.start.to, streamSid: currentStreamSid, extraContext },
                        (base64Payload, onSent) => {
                            // Send audio back to the telephony client
                            if (ws.readyState === WebSocket.OPEN) {
                                ws.send(JSON.stringify({
                                    event: 'media',
                                    streamSid: currentStreamSid,
                                    media: {
                                        payload: base64Payload
                                    }
                                }), (err) => {
                                    if (onSent) onSent();
                                });
                            }

                            // Also relay the bot's own voice to listening dashboards —
                            // otherwise a web listener only ever hears the caller's side.
                            // Tagged 'bot' so the client mixes it separately from the
                            // caller's stream instead of interleaving the two into noise.
                            broadcastToDashboards({
                                type: 'CALL_AUDIO',
                                streamSid: currentStreamSid,
                                payload: base64Payload,
                                source: 'bot'
                            });
                        },
                        (role, text) => {
                            // Record each STT/LLM turn for this call's history log
                            const call = activeCalls.get(currentStreamSid);
                            if (call) call.transcript.push({ role, text });
                        }
                    );

                    // Speak the opening line immediately instead of waiting for the caller
                    aiPipeline.start().catch(err => {
                        console.error(`[PIPELINE] Greeting failed for ${currentStreamSid}:`, err.message);
                    });

                    // Broadcast CALL_START to all connected browser dashboards
                    broadcastToDashboards({
                        type: 'CALL_START',
                        call: {
                            streamSid: currentStreamSid,
                            callSid: data.start.callSid,
                            from: data.start.from,
                            to: data.start.to,
                            direction: data.start.direction
                        }
                    });
                    break;

                case 'media':
                    const audioPayload = data.media.payload;

                    // Feed audio to AI Pipeline
                    if (aiPipeline) {
                        aiPipeline.processAudioChunk(audioPayload);
                    }

                    // Relay incoming live audio chunk to all connected browser dashboards
                    if (currentStreamSid) {
                        broadcastToDashboards({
                            type: 'CALL_AUDIO',
                            streamSid: currentStreamSid,
                            payload: audioPayload,
                            source: 'caller'
                        });
                    }
                    break;

                case 'dtmf':
                    console.log(`[EVENT] DTMF digit pressed by user: ${data.dtmf.digit}`);
                    break;

                case 'mark':
                    console.log(`[EVENT] Mark event received: ${data.mark.name}`);
                    break;

                case 'stop':
                    console.log(`[EVENT] Stream stopped: ${data.streamSid}. Reason: ${data.stop?.reason}`);
                    if (aiPipeline) {
                        aiPipeline.destroy();
                        aiPipeline = null;
                    }
                    if (currentStreamSid) {
                        finalizeCall(currentStreamSid);
                    }
                    break;

                default:
                    console.log(`[EVENT] Unhandled event type: ${data.event}`);
            }
        } catch (error) {
            console.error('Error parsing message from telephony platform:', error);
        }
    });

    ws.on('close', () => {
        console.log('--- TELEPHONY CLIENT DISCONNECTED ---\n');
        if (aiPipeline) {
            aiPipeline.destroy();
            aiPipeline = null;
        }
        if (currentStreamSid) {
            finalizeCall(currentStreamSid);
        }
    });

    ws.on('error', (error) => {
        console.error('Telephony WebSocket error:', error);
    });
});

// Ends a telephony call: removes it from the active-call registry, tells
// dashboards it's over, and persists it to the day's call-history workbook.
// Shared by both the explicit 'stop' event and the socket 'close' handler so
// a call still gets logged even if the platform drops the socket without
// ever sending a 'stop' event.
function finalizeCall(streamSid) {
    const call = activeCalls.get(streamSid);
    if (!call) return;

    activeCalls.delete(streamSid);
    broadcastToDashboards({ type: 'CALL_STOP', streamSid });

    callLogger.appendCallRecord({
        from: call.from,
        to: call.to,
        streamSid: call.streamSid,
        callSid: call.callSid,
        startTime: call.startTime,
        endTime: new Date(),
        transcript: call.transcript
    }).catch(err => {
        console.error(`[CALL LOG] Failed to persist call record for ${streamSid}:`, err.message);
    });
}

// Helper function to broadcast messages to all connected Web Dashboard clients
function broadcastToDashboards(messageObj) {
    const jsonStr = JSON.stringify(messageObj);
    for (const client of dashboardClients) {
        if (client.readyState === WebSocket.OPEN) {
            client.send(jsonStr);
        }
    }
}

const PORT = process.env.PORT || 8080;
server.listen(PORT, () => {
    console.log(`\n======================================================`);
    console.log(`🚀 WSS / HTTP Server is running on port ${PORT}`);
    console.log(`💻 Web Dashboard: http://localhost:${PORT}`);
    console.log(`======================================================\n`);
});