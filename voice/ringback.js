/**
 * voice/ringback.js
 * Generates a gentle, ITU-T / India-standard dual-tone ringback loop
 * (400 Hz + 450 Hz: 0.4s ON, 0.2s OFF, 0.4s ON, 2.0s OFF = 3.0s cycle)
 * pre-encoded as 160-byte (20ms) base64 G.711 μ-law frames at 8kHz.
 *
 * Played to the customer's WebSocket while an outbound CS bridge leg is
 * dialing/ringing so the caller knows the transfer is in progress instead
 * of hearing dead silence.
 */

const { pcm16ToMulaw } = require('./mulaw');

const SAMPLE_RATE = 8000;
const FRAME_MS = 20;
const FRAME_BYTES = (SAMPLE_RATE * FRAME_MS) / 1000; // 160 bytes per 20ms frame
const LOOP_DURATION_SEC = 3.0;
const TOTAL_SAMPLES = Math.round(SAMPLE_RATE * LOOP_DURATION_SEC); // 24000
const TONE_FREQ_A = 400;
const TONE_FREQ_B = 450;
// ~ -18 dBFS combined peak so the ring sounds natural and not harsh on mobile speakers
const PER_TONE_AMPLITUDE = 0.06 * 32767;
const FADE_SAMPLES = Math.round(SAMPLE_RATE * 0.01); // 10ms ramp to prevent clicks
const MULAW_SILENCE = 0xFF;

// Cadence windows in seconds: [start, end)
const ON_WINDOWS = [
    [0.0, 0.4],
    [0.6, 1.0]
];

function findActiveWindow(sampleIndex) {
    const t = sampleIndex / SAMPLE_RATE;
    for (const [start, end] of ON_WINDOWS) {
        if (t >= start && t < end) {
            return {
                startSample: Math.round(start * SAMPLE_RATE),
                endSample: Math.round(end * SAMPLE_RATE)
            };
        }
    }
    return null;
}

function buildRingbackFrames() {
    const mulawLoop = Buffer.alloc(TOTAL_SAMPLES, MULAW_SILENCE);

    for (let i = 0; i < TOTAL_SAMPLES; i++) {
        const win = findActiveWindow(i);
        if (!win) continue;

        let envelope = 1.0;
        const posInWin = i - win.startSample;
        const distFromEnd = win.endSample - 1 - i;
        if (posInWin < FADE_SAMPLES) {
            envelope = posInWin / FADE_SAMPLES;
        } else if (distFromEnd < FADE_SAMPLES) {
            envelope = distFromEnd / FADE_SAMPLES;
        }

        const phase = (2 * Math.PI * i) / SAMPLE_RATE;
        const sample = Math.round(
            envelope * PER_TONE_AMPLITUDE * (Math.sin(TONE_FREQ_A * phase) + Math.sin(TONE_FREQ_B * phase))
        );
        mulawLoop[i] = pcm16ToMulaw(sample);
    }

    const frames = [];
    for (let offset = 0; offset < mulawLoop.length; offset += FRAME_BYTES) {
        frames.push(mulawLoop.subarray(offset, offset + FRAME_BYTES).toString('base64'));
    }
    return frames;
}

const RINGBACK_FRAMES = buildRingbackFrames();

/**
 * Start looping the ringback tone frames every 20ms.
 * @param {(base64Payload: string) => void} onFrame
 * @returns {() => void} stop function (safe to call multiple times)
 */
function startRingback(onFrame) {
    let frameIndex = 0;
    let stopped = false;

    const emitNext = () => {
        if (stopped) return;
        const payload = RINGBACK_FRAMES[frameIndex];
        frameIndex = (frameIndex + 1) % RINGBACK_FRAMES.length;
        onFrame(payload);
    };

    // Emit the first frame immediately so there is no gap after the confirmation TTS
    emitNext();
    const timer = setInterval(emitNext, FRAME_MS);
    if (typeof timer.unref === 'function') {
        timer.unref();
    }

    return function stop() {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
    };
}

module.exports = {
    RINGBACK_FRAMES,
    FRAME_BYTES,
    FRAME_MS,
    startRingback
};
