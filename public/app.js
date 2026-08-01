// Standard ITU-T G.711 Mu-Law 16-bit PCM Lookup Table (256 entries)
const MULAW_TO_PCM16 = new Int16Array([
  -32124, -31100, -30076, -29052, -28028, -27004, -25980, -24956,
  -23932, -22908, -21884, -20860, -19836, -18812, -17788, -16764,
  -15996, -15484, -14972, -14460, -13948, -13436, -12924, -12412,
  -11900, -11388, -10876, -10364, -9852,  -9340,  -8828,  -8316,
  -7932,  -7676,  -7420,  -7164,  -6908,  -6652,  -6396,  -6140,
  -5884,  -5628,  -5372,  -5116,  -4860,  -4604,  -4348,  -4092,
  -3896,  -3768,  -3640,  -3512,  -3384,  -3256,  -3128,  -3000,
  -2872,  -2744,  -2616,  -2488,  -2360,  -2232,  -2104,  -1976,
  -1880,  -1816,  -1752,  -1688,  -1624,  -1560,  -1496,  -1432,
  -1368,  -1304,  -1240,  -1176,  -1112,  -1048,   -984,   -920,
   -872,   -840,   -808,   -776,   -744,   -712,   -680,   -648,
   -616,   -584,   -552,   -520,   -488,   -456,   -424,   -392,
   -368,   -352,   -336,   -320,   -304,   -288,   -272,   -256,
   -240,   -224,   -208,   -192,   -176,   -160,   -144,   -128,
   -116,   -108,   -100,    -92,    -84,    -76,    -68,    -60,
    -52,    -44,    -36,    -28,    -20,    -12,     -4,      0,
  32124,  31100,  30076,  29052,  28028,  27004,  25980,  24956,
  23932,  22908,  21884,  20860,  19836,  18812,  17788,  16764,
  15996,  15484,  14972,  14460,  13948,  13436,  12924,  12412,
  11900,  11388,  10876,  10364,   9852,   9340,   8828,   8316,
   7932,   7676,   7420,   7164,   6908,   6652,   6396,   6140,
   5884,   5628,   5372,   5116,   4860,   4604,   4348,   4092,
   3896,   3768,   3640,   3512,   3384,   3256,   3128,   3000,
   2872,   2744,   2616,   2488,   2360,   2232,   2104,   1976,
   1880,   1816,   1752,   1688,   1624,   1560,   1496,   1432,
   1368,   1304,   1240,   1176,   1112,   1048,    984,    920,
    872,    840,    808,    776,    744,    712,    680,    648,
    616,    584,    552,    520,    488,    456,    424,    392,
    368,    352,    336,    320,    304,    288,    272,    256,
    240,    224,    208,    192,    176,    160,    144,    128,
    116,    108,    100,     92,     84,     76,     68,     60,
     52,     44,     36,     28,     20,     12,      4,      0
]);

function mulawDecode(muLawBuffer) {
    const pcm16 = new Int16Array(muLawBuffer.length);
    for (let i = 0; i < muLawBuffer.length; i++) {
        pcm16[i] = MULAW_TO_PCM16[muLawBuffer[i]];
    }
    return pcm16;
}

function pcmToMulaw(pcmSample) {
    let sign = (pcmSample >> 8) & 0x80;
    if (sign !== 0) pcmSample = -pcmSample;
    if (pcmSample > 32635) pcmSample = 32635;
    pcmSample = pcmSample + 0x84;
    let exponent = 7;
    for (let expMask = 0x4000; (pcmSample & expMask) === 0 && exponent > 0; expMask >>= 1) {
        exponent--;
    }
    let mantissa = (pcmSample >> (exponent + 3)) & 0x0f;
    let mulawByte = ~(sign | (exponent << 4) | mantissa) & 0xff;
    return mulawByte;
}

// Convert Base64 string to Uint8Array
function base64ToUint8Array(base64) {
    const binaryString = atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
}

// Convert Uint8Array to Base64 string
function uint8ArrayToBase64(bytes) {
    let binary = '';
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}


// Fixed-capacity sample queue backed by a typed array. Audio chunks arrive
// every ~20ms and are drained on every hardware audio callback (dozens of
// times/sec) for as long as a call is live — doing that with a plain Array's
// push()/splice() allocates and copies a new array on every single call,
// which floods the GC and is what makes long calls turn the tab (and the
// browser's compositor) sluggish. A ring buffer does both in O(1) with zero
// allocation per push/pull.
class SampleRingBuffer {
    constructor(capacity) {
        this.capacity = capacity;
        this.buffer = new Float32Array(capacity);
        this.start = 0;
        this.length = 0;
    }

    push(samples, len = samples.length) {
        for (let i = 0; i < len; i++) {
            const writeIdx = (this.start + this.length) % this.capacity;
            this.buffer[writeIdx] = samples[i];
            if (this.length < this.capacity) {
                this.length++;
            } else {
                // Buffer full: drop the oldest sample to make room, same
                // effect as the old queue's "trim to MAX_QUEUE_SIZE" step.
                this.start = (this.start + 1) % this.capacity;
            }
        }
    }

    // Fills `out` with up to out.length samples (zero-padded if underrun).
    pull(out) {
        const n = Math.min(out.length, this.length);
        for (let i = 0; i < n; i++) {
            out[i] = this.buffer[(this.start + i) % this.capacity];
        }
        for (let i = n; i < out.length; i++) {
            out[i] = 0;
        }
        this.start = (this.start + n) % this.capacity;
        this.length -= n;
    }
}

// Scratch buffers and helper to avoid GC thrashing/allocations per audio chunk
let rawBytesScratch = new Uint8Array(16384);
let pcm16Scratch = new Int16Array(16384);
let resampleScratch = new Float32Array(16384 * 6);

function ensureBufferCapacity(currentBuffer, requiredSize, Type) {
    if (currentBuffer.length < requiredSize) {
        return new Type(requiredSize * 2);
    }
    return currentBuffer;
}

// Main Application Logic
document.addEventListener('DOMContentLoaded', () => {
    // DOM Elements
    const serverStatusDot = document.getElementById('serverStatusDot');
    const serverStatusText = document.getElementById('serverStatusText');
    const callStateBadge = document.getElementById('callStateBadge');
    const callFrom = document.getElementById('callFrom');
    const callTo = document.getElementById('callTo');
    const callDirectionEl = document.getElementById('callDirection');
    const callSidEl = document.getElementById('callSid');
    const streamSidEl = document.getElementById('streamSid');
    const callDurationEl = document.getElementById('callDuration');

    // KPI Row Elements
    const kpiActiveCallsEl = document.getElementById('kpiActiveCalls');
    const kpiCallsTodayEl = document.getElementById('kpiCallsToday');
    const kpiCallsTodayDeltaEl = document.getElementById('kpiCallsTodayDelta');
    const kpiAvgDurationEl = document.getElementById('kpiAvgDuration');
    const kpiAvgDurationDeltaEl = document.getElementById('kpiAvgDurationDelta');
    const kpiTalkTimeEl = document.getElementById('kpiTalkTime');
    const kpiTalkTimeDeltaEl = document.getElementById('kpiTalkTimeDelta');

    const toggleListenBtn = document.getElementById('toggleListenBtn');
    const visualizerOverlay = document.getElementById('visualizerOverlay');
    const rxChunksEl = document.getElementById('rxChunks');
    const rxRateEl = document.getElementById('rxRate');
    
    const micBtn = document.getElementById('micBtn');
    const micBtnText = document.getElementById('micBtnText');
    const txStatusBadge = document.getElementById('txStatusBadge');
    const txChunksEl = document.getElementById('txChunks');
    const micStateText = document.getElementById('micStateText');
    
    const sendGreetingBtn = document.getElementById('sendGreetingBtn');
    const sendHoldBtn = document.getElementById('sendHoldBtn');
    const sendBeepBtn = document.getElementById('sendBeepBtn');

    // Prompt Editor Elements
    const systemPromptArea = document.getElementById('systemPromptArea');
    const savePromptBtn = document.getElementById('savePromptBtn');
    const promptStatusBadge = document.getElementById('promptStatusBadge');
    const promptSavingText = document.getElementById('promptSavingText');

    // Visualizer Canvas
    const canvas = document.getElementById('incomingVisualizer');
    const canvasCtx = canvas.getContext('2d');

    // State Variables
    let ws = null;
    let activeStreamSid = null;
    let isListening = true;
    let isMicRecording = false;
    let rxChunks = 0;
    let rxBytesTotal = 0;
    let txChunks = 0;
    let lastBytesCheck = Date.now();
    let callStartTime = null;
    let durationTimer = null;

    // High-Quality Web Audio API & Jitter Buffer Engine
    // Caller and bot audio are two independently-paced 20ms streams relayed
    // over the same WebSocket — queuing them together and playing back in
    // arrival order interleaves two unrelated audio sources into one channel
    // (sounds like garbled noise, not either party's actual voice). Keep them
    // in separate queues and mix at the output stage instead, like a real call.
    let audioCtx = null;
    let audioPlaybackNode = null;
    const MAX_QUEUE_SIZE = 48000 * 2; // 2 seconds buffer max, per queue
    const callerAudioQueue = new SampleRingBuffer(MAX_QUEUE_SIZE);
    const botAudioQueue = new SampleRingBuffer(MAX_QUEUE_SIZE);
    // Scratch buffers reused every audio callback instead of allocating fresh
    // arrays 20-40+ times per second.
    const callerScratch = new Float32Array(2048);
    const botScratch = new Float32Array(2048);
    let micStream = null;
    let micAudioSource = null;
    let micProcessorNode = null;
    let micAudioCtx = null;

    // Canvas dimensions setup
    function resizeCanvas() {
        canvas.width = canvas.parentElement.clientWidth;
        canvas.height = canvas.parentElement.clientHeight;
    }
    window.addEventListener('resize', resizeCanvas);
    resizeCanvas();

    // Audio Visualizer Waveform Animation
    let visualizerAnimationId = null;
    let audioWaveformData = new Float32Array(64);

    function startVisualizer() {
        if (!visualizerAnimationId) {
            drawVisualizer();
        }
    }

    function stopVisualizer() {
        if (visualizerAnimationId) {
            cancelAnimationFrame(visualizerAnimationId);
            visualizerAnimationId = null;
            // Clear canvas to dark blue background when call stops
            canvasCtx.fillStyle = '#0b0f19';
            canvasCtx.fillRect(0, 0, canvas.width, canvas.height);
        }
    }

    function drawVisualizer() {
        visualizerAnimationId = requestAnimationFrame(drawVisualizer);

        canvasCtx.fillStyle = 'rgba(11, 15, 25, 0.4)';
        canvasCtx.fillRect(0, 0, canvas.width, canvas.height);

        canvasCtx.lineWidth = 2;
        canvasCtx.strokeStyle = '#3b82f6';
        canvasCtx.beginPath();

        const sliceWidth = canvas.width / audioWaveformData.length;
        let x = 0;

        for (let i = 0; i < audioWaveformData.length; i++) {
            const v = audioWaveformData[i] * 1.5;
            const y = (canvas.height / 2) + (v * (canvas.height / 2));

            if (i === 0) {
                canvasCtx.moveTo(x, y);
            } else {
                canvasCtx.lineTo(x, y);
            }

            x += sliceWidth;
        }

        canvasCtx.lineTo(canvas.width, canvas.height / 2);
        canvasCtx.stroke();
    }

    function initAudioContext() {
        if (!audioCtx) {
            // Use browser default native sample rate for crystal clear audio output
            audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            
            // Create script processor node for continuous streaming playback
            audioPlaybackNode = audioCtx.createScriptProcessor(2048, 0, 1);
            audioPlaybackNode.onaudioprocess = (e) => {
                const outputBuffer = e.outputBuffer.getChannelData(0);
                const reqLength = outputBuffer.length;

                if (!isListening) {
                    outputBuffer.fill(0);
                    return;
                }

                // Pull independently from each queue (one may underflow to
                // silence without affecting the other) and mix them into the
                // single output channel, same as two parties on a real call.
                callerAudioQueue.pull(callerScratch);
                botAudioQueue.pull(botScratch);

                for (let i = 0; i < reqLength; i++) {
                    const mixed = callerScratch[i] + botScratch[i];
                    outputBuffer[i] = Math.max(-1, Math.min(1, mixed));
                }
            };
            audioPlaybackNode.connect(audioCtx.destination);
        }
        if (audioCtx.state === 'suspended') {
            audioCtx.resume();
        }
    }

    // Play incoming 8kHz μ-law audio chunk with linear resampling to audioCtx.sampleRate.
    // `source` is 'caller' or 'bot' — each gets its own queue so the two
    // independently-paced streams get mixed properly instead of interleaved.
    function playMulawAudioChunk(base64Payload, source) {
        if (!isListening) return;
        initAudioContext();

        // 1. Decode base64 to raw bytes
        const binaryString = atob(base64Payload);
        const len = binaryString.length;
        rawBytesScratch = ensureBufferCapacity(rawBytesScratch, len, Uint8Array);
        for (let i = 0; i < len; i++) {
            rawBytesScratch[i] = binaryString.charCodeAt(i);
        }

        // 2. Decode μ-law to PCM16
        pcm16Scratch = ensureBufferCapacity(pcm16Scratch, len, Int16Array);
        for (let i = 0; i < len; i++) {
            pcm16Scratch[i] = MULAW_TO_PCM16[rawBytesScratch[i]];
        }

        // 3. Resample PCM16 to system sample rate
        const srcSampleRate = 8000;
        const targetSampleRate = audioCtx.sampleRate;
        const resampleRatio = targetSampleRate / srcSampleRate;
        const outputLength = Math.floor(len * resampleRatio);

        resampleScratch = ensureBufferCapacity(resampleScratch, outputLength, Float32Array);

        // Linear interpolation resampling from 8kHz to system sample rate (44.1k/48k)
        for (let i = 0; i < outputLength; i++) {
            const srcIdx = i / resampleRatio;
            const idxIndex = Math.floor(srcIdx);
            const frac = srcIdx - idxIndex;

            const s1 = (pcm16Scratch[idxIndex] || 0) / 32768.0;
            const s2 = (pcm16Scratch[idxIndex + 1] || s1) / 32768.0;

            resampleScratch[i] = s1 + frac * (s2 - s1);
        }

        // Push samples into the queue matching this chunk's source (the ring
        // buffer itself drops the oldest samples if this overflows capacity).
        const queue = source === 'bot' ? botAudioQueue : callerAudioQueue;
        queue.push(resampleScratch, outputLength);

        // Update visualizer waveform
        const step = Math.max(1, Math.floor(outputLength / audioWaveformData.length));
        for (let i = 0; i < audioWaveformData.length; i++) {
            audioWaveformData[i] = resampleScratch[i * step] || 0;
        }
    }

    // Connect to WebSocket Server
    function connectWebSocket() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/?clientType=dashboard`;

        ws = new WebSocket(wsUrl);

        ws.onopen = () => {
            console.log('[WSS] Connected to dashboard server');
            serverStatusDot.className = 'status-dot connected';
            serverStatusText.textContent = 'Server Connected';
        };

        ws.onmessage = (event) => {
            try {
                const message = JSON.parse(event.data);

                switch (message.type) {
                    case 'STATUS':
                        if (message.activeCall) {
                            handleCallStart(message.activeCall);
                        } else {
                            handleCallStop();
                        }
                        break;

                    case 'CALL_START':
                        handleCallStart(message.call);
                        break;

                    case 'CALL_AUDIO':
                        if (activeStreamSid && message.streamSid === activeStreamSid) {
                            rxChunks++;
                            rxChunksEl.textContent = rxChunks;
                            rxBytesTotal += message.payload.length;

                            // Calculate KB/s
                            const now = Date.now();
                            if (now - lastBytesCheck >= 1000) {
                                const kbps = ((rxBytesTotal / 1024) / ((now - lastBytesCheck) / 1000)).toFixed(1);
                                rxRateEl.textContent = `${kbps} KB/s`;
                                rxBytesTotal = 0;
                                lastBytesCheck = now;
                            }

                            playMulawAudioChunk(message.payload, message.source);
                        }
                        break;

                    case 'CALL_STOP':
                        handleCallStop();
                        break;
                }
            } catch (err) {
                console.error('[WSS] Error processing message:', err);
            }
        };

        ws.onclose = (event) => {
            if (event.code === 4401) {
                console.log('[WSS] Session expired — redirecting to login');
                window.location.href = 'login.html';
                return;
            }
            console.log('[WSS] Disconnected. Reconnecting in 2s...');
            serverStatusDot.className = 'status-dot disconnected';
            serverStatusText.textContent = 'Disconnected (Reconnecting...)';
            handleCallStop();
            setTimeout(connectWebSocket, 2000);
        };

        ws.onerror = (err) => {
            console.error('[WSS] Error:', err);
        };
    }

    function handleCallStart(callInfo) {
        activeStreamSid = callInfo.streamSid;
        callStateBadge.className = 'badge active';
        callStateBadge.textContent = 'Call Live';
        callFrom.textContent = callInfo.from || 'Unknown';
        callTo.textContent = callInfo.to || 'Unknown';
        callDirectionEl.textContent = callInfo.direction || '--';
        callSidEl.textContent = callInfo.callSid || '--';
        streamSidEl.textContent = callInfo.streamSid;

        visualizerOverlay.style.display = 'none';

        toggleListenBtn.disabled = false;
        micBtn.disabled = false;
        sendGreetingBtn.disabled = false;
        sendHoldBtn.disabled = false;
        sendBeepBtn.disabled = false;

        callStartTime = Date.now();
        if (durationTimer) clearInterval(durationTimer);
        durationTimer = setInterval(updateCallDuration, 1000);

        startVisualizer();
        if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume();
        }

        refreshDashboardSummary();
    }

    function handleCallStop() {
        activeStreamSid = null;
        callStateBadge.className = 'badge';
        callStateBadge.textContent = 'No Active Call';
        callFrom.textContent = '--';
        callTo.textContent = '--';
        callDirectionEl.textContent = '--';
        callSidEl.textContent = '--';
        streamSidEl.textContent = '--';
        callDurationEl.textContent = '00:00';

        visualizerOverlay.style.display = 'block';
        visualizerOverlay.textContent = 'Waiting for incoming call audio...';

        toggleListenBtn.disabled = true;
        micBtn.disabled = true;
        sendGreetingBtn.disabled = true;
        sendHoldBtn.disabled = true;
        sendBeepBtn.disabled = true;

        if (isMicRecording) stopMicrophoneStreaming();
        if (durationTimer) clearInterval(durationTimer);

        stopVisualizer();
        if (audioCtx && audioCtx.state !== 'suspended') {
            audioCtx.suspend();
        }

        // A call just ended and was persisted to today's log — refresh the
        // KPI row rather than waiting for the next periodic poll.
        refreshDashboardSummary();
    }

    // ── KPI Row ─────────────────────────────────────────────────────────────

    function formatHMS(totalSeconds) {
        const secs = Math.max(0, Math.round(totalSeconds));
        const h = Math.floor(secs / 3600);
        const m = Math.floor((secs % 3600) / 60);
        const s = secs % 60;
        return [h, m, s].map(n => String(n).padStart(2, '0')).join(':');
    }

    function formatMS(totalSeconds) {
        const secs = Math.max(0, Math.round(totalSeconds));
        const m = Math.floor(secs / 60);
        const s = secs % 60;
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    // Signed, direction-neutral delta text — whether "more" is good or bad
    // depends on context we don't know (a busier day, a longer call), so this
    // reports the comparison without asserting a value judgment via color.
    function renderDelta(el, current, previous, formatFn) {
        if (!Number.isFinite(current) || !Number.isFinite(previous)) {
            el.textContent = '';
            return;
        }
        const diff = current - previous;
        if (diff === 0) {
            el.textContent = 'Same as yesterday';
            return;
        }
        const arrow = diff > 0 ? '↑' : '↓';
        const magnitude = formatFn ? formatFn(Math.abs(diff)) : Math.abs(diff);
        el.textContent = `${arrow} ${magnitude} vs yesterday`;
    }

    // A session can expire (or get revoked) while this tab stays open —
    // bounce back to login instead of leaving the page showing stale/broken data.
    function redirectIfUnauthenticated(res) {
        if (res.status === 401) {
            window.location.href = 'login.html';
            return true;
        }
        return false;
    }

    async function refreshDashboardSummary() {
        try {
            const [statusRes, summaryRes] = await Promise.all([
                fetch('/status'),
                fetch('/api/call-history/summary')
            ]);
            if (redirectIfUnauthenticated(statusRes) || redirectIfUnauthenticated(summaryRes)) return;
            const status = await statusRes.json();
            const summary = await summaryRes.json();

            if (status.success) {
                kpiActiveCallsEl.textContent = status.activeCallsCount;
            }

            if (summary.success) {
                const { today, previous } = summary;
                kpiCallsTodayEl.textContent = today.totalCalls;
                renderDelta(kpiCallsTodayDeltaEl, today.totalCalls, previous.totalCalls, n => n);

                kpiAvgDurationEl.textContent = formatMS(today.avgDurationSec);
                // Only compare averages when both days actually had calls —
                // a day with zero calls has no real average to compare against.
                if (today.totalCalls > 0 && previous.totalCalls > 0) {
                    renderDelta(kpiAvgDurationDeltaEl, today.avgDurationSec, previous.avgDurationSec, formatMS);
                } else {
                    kpiAvgDurationDeltaEl.textContent = '';
                }

                kpiTalkTimeEl.textContent = formatHMS(today.totalDurationSec);
                renderDelta(kpiTalkTimeDeltaEl, today.totalDurationSec, previous.totalDurationSec, formatHMS);
            }
        } catch (err) {
            console.error('[DASHBOARD] Failed to refresh summary KPIs:', err);
        }
    }

    function updateCallDuration() {
        if (!callStartTime) return;
        const elapsedSec = Math.floor((Date.now() - callStartTime) / 1000);
        const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
        const secs = String(elapsedSec % 60).padStart(2, '0');
        callDurationEl.textContent = `${mins}:${secs}`;
    }

    // Toggle Listening Mute
    toggleListenBtn.addEventListener('click', () => {
        isListening = !isListening;
        toggleListenBtn.textContent = isListening ? 'Mute Speaker' : 'Unmute Speaker';
    });

    // Start / Stop Microphone Stream to Call
    async function startMicrophoneStreaming() {
        initAudioContext();
        try {
            micStream = await navigator.mediaDevices.getUserMedia({ audio: { sampleRate: 8000, channelCount: 1 } });
            
            // Create audio graph for processing
            micAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
            micAudioSource = micAudioCtx.createMediaStreamSource(micStream);
            
            // Create processor node (buffer size 2048 samples)
            micProcessorNode = micAudioCtx.createScriptProcessor(2048, 1, 1);

            micProcessorNode.onaudioprocess = (e) => {
                if (!isMicRecording || !activeStreamSid || ws.readyState !== WebSocket.OPEN) return;

                const inputFloat32 = e.inputBuffer.getChannelData(0);
                
                // Downsample input float32 to 8kHz PCM16 and mu-law
                const inputSampleRate = micAudioCtx.sampleRate;
                const targetSampleRate = 8000;
                const ratio = inputSampleRate / targetSampleRate;
                const targetLength = Math.floor(inputFloat32.length / ratio);
                
                const mulawBytes = new Uint8Array(targetLength);
                for (let i = 0; i < targetLength; i++) {
                    const srcIdx = Math.floor(i * ratio);
                    const sample = Math.max(-1, Math.min(1, inputFloat32[srcIdx]));
                    const pcm16 = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
                    mulawBytes[i] = pcmToMulaw(Math.floor(pcm16));
                }

                // Send encoded mu-law audio chunk over WebSocket to server
                const payloadBase64 = uint8ArrayToBase64(mulawBytes);
                ws.send(JSON.stringify({
                    type: 'SEND_AUDIO',
                    streamSid: activeStreamSid,
                    payload: payloadBase64
                }));

                txChunks++;
                txChunksEl.textContent = txChunks;
            };

            micAudioSource.connect(micProcessorNode);
            micProcessorNode.connect(micAudioCtx.destination);

            isMicRecording = true;
            micBtn.classList.add('recording');
            micBtnText.textContent = 'Stop Speaking';
            txStatusBadge.className = 'badge active';
            txStatusBadge.textContent = 'Transmitting Live Mic';
            micStateText.textContent = 'Live Streaming';
        } catch (err) {
            console.error('Error accessing microphone:', err);
            alert('Failed to access microphone. Please allow microphone permissions in browser.');
        }
    }

    function stopMicrophoneStreaming() {
        isMicRecording = false;
        if (micStream) {
            micStream.getTracks().forEach(track => track.stop());
            micStream = null;
        }
        if (micProcessorNode) {
            micProcessorNode.disconnect();
            micProcessorNode = null;
        }
        if (micAudioSource) {
            micAudioSource.disconnect();
            micAudioSource = null;
        }
        if (micAudioCtx) {
            // Each push-to-talk session spins up its own AudioContext (tied to
            // the getUserMedia stream); without closing it here, every toggle
            // leaks a live audio rendering thread that never gets reclaimed.
            micAudioCtx.close();
            micAudioCtx = null;
        }
        micBtn.classList.remove('recording');
        micBtnText.textContent = 'Push to Talk';
        txStatusBadge.className = 'badge badge-outline';
        txStatusBadge.textContent = 'Idle';
        micStateText.textContent = 'Inactive';
    }

    micBtn.addEventListener('click', () => {
        if (!isMicRecording) {
            startMicrophoneStreaming();
        } else {
            stopMicrophoneStreaming();
        }
    });

    // Helper to send generated audio tones/clips to the phone call
    function sendGeneratedAudioTone(freq, durationMs) {
        if (!activeStreamSid || ws.readyState !== WebSocket.OPEN) return;

        const numSamples = Math.floor(8000 * (durationMs / 1000));
        const mulawBytes = new Uint8Array(numSamples);

        for (let i = 0; i < numSamples; i++) {
            const t = i / 8000;
            const floatSample = Math.sin(2 * Math.PI * freq * t);
            const pcm16 = Math.floor(floatSample * 0x7FFF);
            mulawBytes[i] = pcmToMulaw(pcm16);
        }

        const payloadBase64 = uint8ArrayToBase64(mulawBytes);
        ws.send(JSON.stringify({
            type: 'SEND_AUDIO',
            streamSid: activeStreamSid,
            payload: payloadBase64
        }));

        txChunks++;
        txChunksEl.textContent = txChunks;
    }

    sendGreetingBtn.addEventListener('click', () => {
        // Send a pleasant two-tone chime greeting (440Hz + 880Hz)
        sendGeneratedAudioTone(440, 300);
        setTimeout(() => sendGeneratedAudioTone(880, 500), 300);
    });

    sendHoldBtn.addEventListener('click', () => {
        // Send a soft hold tone (350Hz)
        sendGeneratedAudioTone(350, 1000);
    });

    sendBeepBtn.addEventListener('click', () => {
        // Send a sharp beep (1000Hz)
        sendGeneratedAudioTone(1000, 200);
    });

    // Fetch and load System Prompt
    async function loadSystemPrompt() {
        try {
            const response = await fetch('/api/prompt');
            if (redirectIfUnauthenticated(response)) return;
            const data = await response.json();
            if (data.success) {
                systemPromptArea.value = data.prompt;
                promptStatusBadge.textContent = 'Loaded';
                promptStatusBadge.className = 'badge badge-outline';
                savePromptBtn.disabled = false;
            } else {
                promptStatusBadge.textContent = 'Error Loading';
                promptStatusBadge.className = 'badge active';
            }
        } catch (err) {
            console.error('Error loading system prompt:', err);
            promptStatusBadge.textContent = 'Load Failed';
        }
    }

    savePromptBtn.addEventListener('click', async () => {
        const updatedPrompt = systemPromptArea.value;
        savePromptBtn.disabled = true;
        promptSavingText.style.display = 'inline';
        promptStatusBadge.textContent = 'Saving...';
        
        try {
            const response = await fetch('/api/prompt', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ prompt: updatedPrompt })
            });
            const data = await response.json();
            if (data.success) {
                promptStatusBadge.textContent = 'Saved';
                promptStatusBadge.className = 'badge badge-outline';
            } else {
                promptStatusBadge.textContent = 'Save Error';
                alert('Failed to save prompt: ' + data.error);
            }
        } catch (err) {
            console.error('Error saving prompt:', err);
            promptStatusBadge.textContent = 'Save Failed';
            alert('Failed to save prompt due to a network error.');
        } finally {
            savePromptBtn.disabled = false;
            promptSavingText.style.display = 'none';
        }
    });

    // Logout
    document.getElementById('logoutBtn').addEventListener('click', async () => {
        try {
            await fetch('/api/logout', { method: 'POST' });
        } catch (err) {
            console.error('[LOGOUT] Request failed:', err);
        }
        window.location.href = 'login.html';
    });

    // Start WebSocket connection
    connectWebSocket();
    loadSystemPrompt();
    refreshDashboardSummary();
    // Fallback poll — call-start/stop events already trigger an immediate
    // refresh, this just covers e.g. the day rolling over to a new log file.
    setInterval(refreshDashboardSummary, 60000);
});
