/**
 * voice/vad.js
 * Voice Activity Detection (VAD) for server-side audio streams
 * Reference: Lyra App.jsx - checkSilence() function
 *
 * Analyzes incoming μ-law audio chunks for speech energy.
 * Accumulates audio during speech and fires a callback when silence is detected.
 */

const { mulawDecode } = require('./mulaw');

// ─── Default VAD Configuration ────────────────────────────────────────────────

const DEFAULT_VAD_CONFIG = {
    silenceThreshold: 200,    // RMS energy floor (0–32768 scale) — never trigger below this even on a dead-quiet line
    silenceDurationMs: 1000,  // Consecutive ms of silence before firing onstop
    maxRecordingMs: 30000,    // Maximum recording length before forced stop
    sampleRate: 8000,         // Telephony audio sample rate
    noiseMargin: 2.5,         // Effective threshold = noise floor * this margin (adapts to line/background noise)
    noiseFloorAlpha: 0.05,    // EMA smoothing for the noise floor estimate (higher = adapts faster)
    confirmChunks: 3,         // Consecutive above-threshold chunks (~60ms @ 20ms/chunk) required before treating a blip as real speech
    preBufferChunks: 8        // Rolling lookback (~160ms) so soft opening consonants aren't clipped
};

// ─── VoiceActivityDetector Class ─────────────────────────────────────────────

/**
 * Server-side VAD for a single telephony call stream.
 * Feed μ-law chunks via `processChunk()`. Listens for speech start/stop events.
 *
 * @fires 'start'  - When speech is first detected (recording begins)
 * @fires 'stop'   - When silence exceeds silenceDurationMs (recording ends, audioBuffer ready)
 */
class VoiceActivityDetector {
    /**
     * @param {Object} config         - VAD configuration options
     * @param {Function} onSpeechEnd  - Called with (pcm16Buffer: Int16Array) when speech ends
     * @param {Function} [onSpeechStart] - Optional callback when speech begins
     */
    constructor(config = {}, onSpeechEnd, onSpeechStart = null) {
        this.config = { ...DEFAULT_VAD_CONFIG, ...config };
        this.onSpeechEnd = onSpeechEnd;
        this.onSpeechStart = onSpeechStart;

        this._isSpeaking = false;
        this._silenceTimer = null;
        this._recordingTimer = null;
        this._audioAccumulator = [];   // Array of Int16Array chunks
        this._totalSamplesAccumulated = 0;
        this._startTime = null;

        // Noise-adaptive detection: track the ambient noise floor so a brief
        // click/cough/line-static blip doesn't get mistaken for speech and
        // derail the conversation.
        this._noiseFloor = this.config.silenceThreshold;
        this._pendingStreak = 0;   // consecutive above-threshold chunks not yet confirmed as real speech
        this._preBuffer = [];      // rolling lookback so confirmed speech isn't clipped at the start
        this._silenceChunks = 0;   // trailing below-threshold chunks since last speech energy
    }

    /**
     * Process an incoming μ-law audio base64 payload chunk.
     * Automatically detects speech / silence.
     * @param {string} base64Payload - base64 encoded μ-law bytes from media stream
     */
    processChunk(base64Payload) {
        const mulawBuffer = Buffer.from(base64Payload, 'base64');
        const pcm16 = mulawDecode(mulawBuffer);

        // Calculate RMS energy of this chunk
        const rms = calculateRms(pcm16);

        // Effective threshold rides above the adaptive noise floor instead of
        // a single fixed number, so a noisier line needs a louder signal to
        // count as speech while a quiet line stays sensitive.
        const effectiveThreshold = Math.max(
            this.config.silenceThreshold,
            this._noiseFloor * this.config.noiseMargin
        );

        if (rms > effectiveThreshold) {
            // ── ABOVE THRESHOLD ─────────────────────────────────────────────
            this._clearSilenceTimer();
            this._silenceChunks = 0;

            if (this._isSpeaking) {
                // Already confirmed speech — keep accumulating.
                this._audioAccumulator.push(pcm16);
                this._totalSamplesAccumulated += pcm16.length;
                return;
            }

            // Not yet confirmed: keep a rolling pre-buffer so opening syllables
            // aren't clipped once confirmChunks consecutive loud chunks arrive.
            this._preBuffer.push(pcm16);
            if (this._preBuffer.length > this.config.preBufferChunks) this._preBuffer.shift();
            this._pendingStreak++;

            if (this._pendingStreak < this.config.confirmChunks) return;

            // Confirmed — speech has genuinely started. Seed the accumulator
            // with the pre-buffer so the first syllables aren't clipped.
            this._isSpeaking = true;
            this._audioAccumulator = [...this._preBuffer];
            this._totalSamplesAccumulated = this._preBuffer.reduce((sum, c) => sum + c.length, 0);
            this._preBuffer = [];
            this._pendingStreak = 0;
            this._startTime = Date.now();

            if (this.onSpeechStart) this.onSpeechStart();

            // Maximum recording guard
            this._recordingTimer = setTimeout(() => {
                this._fireSpeechEnd();
            }, this.config.maxRecordingMs);

        } else {
            // ── BELOW THRESHOLD ─────────────────────────────────────────────
            if (this._isSpeaking) {
                // CRITICAL: Preserve soft consonants and natural inter-word
                // pauses inside an active utterance instead of dropping frames
                // (dropping below-threshold frames splices words together and
                // garbles Hindi STT).
                this._audioAccumulator.push(pcm16);
                this._totalSamplesAccumulated += pcm16.length;
                this._silenceChunks++;

                if (!this._silenceTimer) {
                    this._silenceTimer = setTimeout(() => {
                        this._fireSpeechEnd();
                    }, this.config.silenceDurationMs);
                }
            } else {
                // Slowly adapt the noise floor only while idle (never during speech)
                this._noiseFloor = this._noiseFloor * (1 - this.config.noiseFloorAlpha) + rms * this.config.noiseFloorAlpha;
                // Keep rolling lookback warm, but reset streak so isolated blips can't trigger
                this._preBuffer.push(pcm16);
                if (this._preBuffer.length > this.config.preBufferChunks) this._preBuffer.shift();
                this._pendingStreak = 0;
            }
        }
    }

    /**
     * Current estimate of the ambient noise floor (RMS, 0–32768 scale).
     * Exposed so other detectors (e.g. barge-in) can derive a threshold
     * relative to the same line conditions instead of a flat number.
     */
    get noiseFloor() {
        return this._noiseFloor;
    }

    /**
     * Manually stop and flush any accumulated audio.
     * Call this when the call ends to prevent audio loss.
     */
    flush() {
        if (this._isSpeaking && this._totalSamplesAccumulated > 0) {
            this._fireSpeechEnd();
        }
        this.reset();
    }

    /**
     * Reset state without firing any callbacks.
     */
    reset() {
        this._clearSilenceTimer();
        this._clearRecordingTimer();
        this._isSpeaking = false;
        this._audioAccumulator = [];
        this._totalSamplesAccumulated = 0;
        this._startTime = null;
        this._pendingStreak = 0;
        this._preBuffer = [];
        this._silenceChunks = 0;
    }

    get isSpeaking() {
        return this._isSpeaking;
    }

    get durationMs() {
        if (!this._startTime) return 0;
        return Date.now() - this._startTime;
    }

    // ── Private ──────────────────────────────────────────────────────────────

    _fireSpeechEnd() {
        this._clearSilenceTimer();
        this._clearRecordingTimer();

        if (!this._isSpeaking || this._totalSamplesAccumulated === 0) {
            this._isSpeaking = false;
            return;
        }

        this._isSpeaking = false;

        // Keep up to ~200ms (10 chunks) of trailing silence so final consonants
        // stay natural, and trim excess dead air from the end.
        const keepTrailing = 10;
        if (this._silenceChunks > keepTrailing && this._audioAccumulator.length > keepTrailing) {
            const trimCount = Math.min(this._silenceChunks - keepTrailing, this._audioAccumulator.length - 1);
            this._audioAccumulator.splice(this._audioAccumulator.length - trimCount, trimCount);
        }
        this._silenceChunks = 0;

        // Merge all accumulated Int16Array chunks into one contiguous buffer
        const merged = mergeInt16Arrays(this._audioAccumulator);
        this._audioAccumulator = [];
        this._totalSamplesAccumulated = 0;

        // Fire the callback with the complete speech buffer
        if (this.onSpeechEnd) {
            try {
                this.onSpeechEnd(merged);
            } catch (e) {
                console.error('[VAD] onSpeechEnd callback error:', e);
            }
        }
    }

    _clearSilenceTimer() {
        if (this._silenceTimer) {
            clearTimeout(this._silenceTimer);
            this._silenceTimer = null;
        }
    }

    _clearRecordingTimer() {
        if (this._recordingTimer) {
            clearTimeout(this._recordingTimer);
            this._recordingTimer = null;
        }
    }
}

// ─── Utility Functions ────────────────────────────────────────────────────────

/**
 * Calculate Root Mean Square energy of a PCM16 array.
 * @param {Int16Array} samples
 * @returns {number} RMS value (0–32768 range)
 */
function calculateRms(samples) {
    if (!samples || samples.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
        sum += samples[i] * samples[i];
    }
    return Math.sqrt(sum / samples.length);
}

/**
 * Merge multiple Int16Array chunks into a single contiguous Int16Array.
 * @param {Int16Array[]} chunks
 * @returns {Int16Array}
 */
function mergeInt16Arrays(chunks) {
    const totalLength = chunks.reduce((sum, c) => sum + c.length, 0);
    const merged = new Int16Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
    }
    return merged;
}

module.exports = { VoiceActivityDetector, calculateRms, mergeInt16Arrays, DEFAULT_VAD_CONFIG };
