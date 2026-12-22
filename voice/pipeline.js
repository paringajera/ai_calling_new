/**
 * voice/pipeline.js
 * End-to-end Voice Pipeline for an active telephony call
 * Reference: Lyra App.jsx - handleAudioBlob() + handleUserText()
 *
 * Connects VAD → STT (Whisper) → LLM (LLaMA) → TTS (Google) → μ-law output
 * One VoicePipeline instance per active call.
 */

const { VoiceActivityDetector, calculateRms } = require('./vad');
const { base64MulawToPcm16 } = require('./mulaw');
const { transcribeAudio } = require('../ai/stt');
const { synthesizeSpeech } = require('../ai/tts');
const { CallSession } = require('../ai/agent');
const appConfig = require('../config/appConfig');

// Barge-in requires a stronger, sustained signal than normal turn-taking VAD
// so brief line noise/echo can't false-trigger an interruption of the bot's
// own speech. The floor rides above the VAD's live noise-floor estimate
// (same adaptive tracking used for normal turn-taking) rather than a single
// flat number, so a noisier line needs a louder signal to count.
const BARGE_IN_RMS_THRESHOLD = 500;
const BARGE_IN_NOISE_MARGIN = 3.0;
const BARGE_IN_CONFIRM_CHUNKS = 3; // consecutive above-threshold chunks (~60ms) required

// If the caller says nothing for this long after the bot finishes speaking,
// nudge them — this is a live call, not a chat window, so dead air needs to
// be broken proactively rather than waiting indefinitely for input.
const SILENCE_WATCHDOG_MS = 5000;
const MAX_SILENCE_RETRIES = 2; // give up after this many consecutive nudges with no response

const FRAME_BYTES = 160; // 20ms @ 8kHz mulaw — standard G.711 telephony frame size
const FRAME_MS = 20;

/**
 * Split text into sentence-sized chunks for streaming TTS — synthesizing and
 * playing sentence-by-sentence means playback can start after the first
 * sentence (~1-1.5s) instead of waiting for the model's entire multi-sentence
 * reply to finish synthesizing (measured 5.3s for a ~400-character greeting,
 * vs 1.15s for just its first sentence — that gap was the whole "voice takes
 * 7-8s to start" complaint). Splits only on Devanagari danda (।), "?", "!" —
 * deliberately NOT on "." since Hindi replies mix in English abbreviations
 * ("Mr. Jatin Doshi") that would get wrongly cut mid-title otherwise.
 * @param {string} text
 * @returns {string[]}
 */
function splitIntoSentences(text) {
    const parts = text.match(/[^।?!]+[।?!]*/g) || [text];
    return parts.map(s => s.trim()).filter(Boolean);
}

class VoicePipeline {
    /**
     * @param {Object} callInfo           - { callSid, from, to, streamSid, extraContext }
     * @param {Function} sendAudioToCall  - Callback to send base64 μ-law back into the call
     * @param {Function} [onTranscript]   - Optional: called with (role, text) for logging
     */
    constructor(callInfo, sendAudioToCall, onTranscript = null) {
        this.callInfo = callInfo;
        this.sendAudioToCall = sendAudioToCall;
        this.onTranscript = onTranscript;

        this.isBotSpeaking = false;
        this._playbackTimer = null;
        this._playbackQueue = [];
        this._streamRemainder = Buffer.alloc(0);
        this._streamFinished = true; // true = no more sentences pending synthesis for the current turn
        this._bargeInStreak = 0;
        this._turnId = 0; // monotonic turn counter — lets a stale, overlapping turn detect it's been superseded
        this._silenceWatchdogTimer = null;
        this._silenceRetryCount = 0;
        this.onTransferCall = callInfo.onTransferCall || null;
        this._pendingTransfer = null;
        this._transferred = false;
        this.session = new CallSession(
            callInfo.callSid,
            callInfo.from,
            callInfo.to,
            callInfo.extraContext,
            {
                callerDetails: callInfo.callerDetails || null,
                onTransfer: (destination, reason) => this._queueTransfer(destination, reason)
            }
        );

        // Initialize VAD with speech-end callback reading live config values
        const vadCfg = appConfig.getConfig().vad;
        this.vad = new VoiceActivityDetector(
            {
                silenceThreshold: vadCfg.silenceThreshold,
                silenceDurationMs: vadCfg.silenceMs,
                noiseMargin: vadCfg.noiseMargin,
                confirmChunks: vadCfg.confirmChunks,
                maxRecordingMs: 30000
            },
            (pcm16Buffer) => this._onSpeechDetected(pcm16Buffer),
            () => {
                console.log(`[PIPELINE:${callInfo.callSid}] Caller speech started`);
                this._clearSilenceWatchdog();
                this._silenceRetryCount = 0;
            }
        );

        console.log(`[PIPELINE] Created for call ${callInfo.callSid} (${callInfo.from} → ${callInfo.to})`);
    }

    /**
     * Speak the opening line immediately when the call connects, instead of
     * waiting for the caller to talk first (that round trip was the source
     * of the multi-second dead air after connect).
     */
    async start() {
        console.log(`[PIPELINE:${this.callInfo.callSid}] Call connected — opening greeting...`);
        const myTurn = this._beginTurn();
        await this._respondAndSpeak('(Call just connected. Greet the customer now and state the purpose of the call, per your instructions.)', myTurn);
    }

    /**
     * Feed an incoming μ-law audio base64 chunk from the telephony media stream.
     * Only test for barge-in interruptions when the bot is ACTIVELY speaking audio
     * out loud. While the bot is preparing speech (LLM/TTS synthesis), line noise
     * must not kill the in-flight greeting or turn.
     * @param {string} base64Payload
     */
    processAudioChunk(base64Payload) {
        if (this._transferred) return;
        if (this._playbackTimer) {
            this._checkBargeIn(base64Payload);
            return;
        }
        if (!this.isBotSpeaking) {
            this.vad.processChunk(base64Payload);
        }
    }

    /**
     * Requires a few consecutive strong-energy chunks (~60ms) before treating
     * incoming audio as a genuine interruption, so brief noise/echo while the
     * bot is talking doesn't cut it off. Once confirmed, stop the bot and
     * start capturing the caller's speech immediately via the normal VAD.
     * @param {string} base64Payload
     */
    _checkBargeIn(base64Payload) {
        if (this._pendingTransfer || this._transferred) return;
        const vadCfg = appConfig.getConfig().vad;
        const pcm16 = base64MulawToPcm16(base64Payload);
        const rms = calculateRms(pcm16);
        const effectiveThreshold = Math.max(
            vadCfg.bargeInRmsThreshold || BARGE_IN_RMS_THRESHOLD,
            this.vad.noiseFloor * (vadCfg.bargeInNoiseMargin || BARGE_IN_NOISE_MARGIN)
        );

        if (rms <= effectiveThreshold) {
            this._bargeInStreak = 0;
            return;
        }

        this._bargeInStreak++;
        if (this._bargeInStreak < (vadCfg.bargeInConfirmChunks || BARGE_IN_CONFIRM_CHUNKS)) return;

        console.log(`[PIPELINE:${this.callInfo.callSid}] Barge-in confirmed — stopping to listen`);
        this._bargeInStreak = 0;
        this._turnId++; // invalidate whatever turn is currently in flight (thinking or speaking)
        this._stopPlayback();
        this.vad.processChunk(base64Payload);
    }

    /**
     * Clean up when call ends — reset VAD without triggering ghost speech-end turns.
     */
    destroy() {
        this._turnId++; // discard any in-flight turn so late STT/LLM/TTS results are ignored
        this._pendingTransfer = null;
        this._transferred = true;
        this._clearSilenceWatchdog();
        this._stopPlayback();
        this.vad.reset();
        console.log(`[PIPELINE] Destroyed for call ${this.callInfo.callSid}`);
    }

    // ── Private ──────────────────────────────────────────────────────────────

    /**
     * Claim a new turn: bump the turn counter and mark the pipeline busy
     * immediately (not just once audio starts playing). This closes the gap
     * where STT/LLM/TTS was "thinking" with isBotSpeaking still false — during
     * that gap, any caller audio went through the raw VAD path instead of the
     * barge-in gate, letting a second _onSpeechDetected() fire concurrently
     * and race the first one (both mutating history, both eventually calling
     * _playAudio(), with whichever finished TTS last cutting off the other
     * mid-sentence — the bot audibly jumping to a different reply).
     * @returns {number} this turn's id — pass it through to _respondAndSpeak
     */
    _beginTurn() {
        this._clearSilenceWatchdog();
        const myTurn = ++this._turnId;
        this.isBotSpeaking = true;
        return myTurn;
    }

    /** @param {number} myTurn @returns {boolean} true if a newer turn has since superseded this one */
    _isStale(myTurn) {
        return myTurn !== this._turnId;
    }

    /**
     * Release the "busy" flag, but only if this turn is still the current one
     * — a stale/superseded turn must not clobber a newer turn's state.
     * @param {number} myTurn
     */
    _endTurnIfCurrent(myTurn) {
        if (!this._isStale(myTurn)) this.isBotSpeaking = false;
    }

    /**
     * Called by VAD when speech segment ends.
     * Runs the full STT → LLM → TTS pipeline.
     * @param {Int16Array} pcm16Buffer - Merged PCM16 speech audio at 8kHz
     */
    async _onSpeechDetected(pcm16Buffer) {
        if (!pcm16Buffer || pcm16Buffer.length < 2400) {
            console.log(`[PIPELINE:${this.callInfo.callSid}] Ignoring too-short audio burst (${pcm16Buffer ? pcm16Buffer.length : 0} samples)`);
            return;
        }
        const myTurn = this._beginTurn();
        try {
            // 1. Normalize quiet phone audio & convert PCM16 to WAV for STT
            const { normalized, peak, gain } = normalizePcm16(pcm16Buffer);
            const wavBuffer = pcm16ToWav(normalized);
            const durationMs = Math.round((pcm16Buffer.length / 8000) * 1000);

            console.log(`[PIPELINE:${this.callInfo.callSid}] STT → Transcribing ${durationMs}ms (peak=${peak}, gain=${gain.toFixed(1)}x, provider=${process.env.STT_PROVIDER || 'auto'})...`);

            // 2. Transcribe with configured STT provider (Sarvam / Groq Whisper)
            const turnStart = Date.now();
            const sttStart = turnStart;
            let userText = '';
            try {
                userText = await transcribeAudio(wavBuffer, 'audio/wav', 'hi');
            } catch (sttErr) {
                console.error(`[PIPELINE:${this.callInfo.callSid}] STT error:`, sttErr.message);
                this._endTurnIfCurrent(myTurn);
                return;
            }
            const sttMs = Date.now() - sttStart;
            console.log(`[PIPELINE:${this.callInfo.callSid}] STT raw (${sttMs}ms) → "${userText}"`);

            // A barge-in (or another completed turn) may have superseded us
            // while STT was in flight — drop this turn rather than act on it.
            if (this._isStale(myTurn)) return;

            // Clean special tokens (e.g. <|hi|>, <|en|>) and trim
            userText = (userText || '').replace(/<\|.*?\|>/g, '').trim();

            if (!userText || userText.length < 2 || /^[^a-zA-Z0-9\u0900-\u097F]+$/.test(userText)) {
                console.log(`[PIPELINE:${this.callInfo.callSid}] STT: Empty/hallucination/noise — skipping`);
                this._endTurnIfCurrent(myTurn);
                return;
            }

            console.log(`[PIPELINE:${this.callInfo.callSid}] STT → "${userText}"`);
            if (this.onTranscript) this.onTranscript('user', userText);

            // 3-5. LLM response → TTS → stream audio back
            await this._respondAndSpeak(userText, myTurn, { turnStart, sttMs });

        } catch (err) {
            console.error(`[PIPELINE:${this.callInfo.callSid}] Unexpected error:`, err);
            this._endTurnIfCurrent(myTurn);
        }
    }

    /**
     * Run the LLM turn for the given input text and speak the reply.
     * Shared by both the opening greeting (start()) and post-VAD turns.
     * @param {string} userText
     * @param {number} myTurn - turn id from _beginTurn(), used to detect staleness
     */
    async _respondAndSpeak(userText, myTurn, metrics = null) {
        // Get LLM response (with tool calls if needed)
        const llmStart = Date.now();
        console.log(`[PIPELINE:${this.callInfo.callSid}] LLM → Processing...`);
        let assistantText = '';
        try {
            assistantText = await this.session.respond(userText, (toolName, args, result) => {
                console.log(`[PIPELINE:${this.callInfo.callSid}] TOOL CALL: ${toolName}(${JSON.stringify(args)}) → ${result}`);
            });
        } catch (llmErr) {
            console.error(`[PIPELINE:${this.callInfo.callSid}] LLM error:`, llmErr.message);
            this._endTurnIfCurrent(myTurn);
            return;
        }
        const llmMs = Date.now() - llmStart;

        // Superseded while the LLM call was in flight — a newer turn already
        // owns isBotSpeaking, so don't touch it and don't speak this reply.
        if (this._isStale(myTurn)) return;

        if (!assistantText) {
            this._endTurnIfCurrent(myTurn);
            return;
        }

        console.log(`[PIPELINE:${this.callInfo.callSid}] LLM (${llmMs}ms) → "${assistantText}"`);
        if (this.onTranscript) this.onTranscript('assistant', assistantText);

        // TTS → synthesize and stream sentence-by-sentence. Providers that
        // support streaming (Cartesia) emit raw μ-law chunks via onChunk so
        // playback starts on the first frame (~150-250ms TTFB) instead of
        // waiting for the entire sentence download.
        const sentences = splitIntoSentences(assistantText);
        console.log(`[PIPELINE:${this.callInfo.callSid}] TTS → Synthesizing ${sentences.length} sentence(s)...`);

        const ttsStart = Date.now();
        let ttsTtfbMs = null;
        let started = false;
        for (const sentence of sentences) {
            // Superseded (barge-in, or a newer turn) — stop synthesizing further
            // sentences rather than continuing to burn API calls for nothing.
            if (this._isStale(myTurn)) return;

            let streamedAny = false;
            let mulawBuffer;
            try {
                mulawBuffer = await synthesizeSpeech(sentence, null, (chunk) => {
                    if (this._isStale(myTurn) || !chunk || chunk.length === 0) return;
                    streamedAny = true;
                    if (!started) {
                        ttsTtfbMs = Date.now() - ttsStart;
                        this._beginStream();
                        started = true;
                    }
                    this._queueStreamChunk(chunk);
                });
            } catch (ttsErr) {
                console.error(`[PIPELINE:${this.callInfo.callSid}] TTS error on a sentence:`, ttsErr.message);
                continue; // skip this sentence, keep going rather than losing the whole reply
            }

            if (this._isStale(myTurn)) return;

            // Non-streaming providers (Google / Sarvam) return the full buffer without calling onChunk
            if (!streamedAny && mulawBuffer && mulawBuffer.length > 0) {
                if (!started) {
                    ttsTtfbMs = Date.now() - ttsStart;
                    this._beginStream();
                    started = true;
                }
                this._queueStreamChunk(mulawBuffer);
            }
        }

        if (started) {
            this._flushStreamRemainder();
            this._finishStream();
            const totalMs = metrics && metrics.turnStart ? Date.now() - metrics.turnStart : null;
            const sttLabel = metrics && metrics.sttMs !== undefined ? `STT=${metrics.sttMs}ms | ` : '';
            console.log(`[PIPELINE:${this.callInfo.callSid}] TIMING → ${sttLabel}LLM=${llmMs}ms | TTS_TTFB=${ttsTtfbMs ?? 'n/a'}ms${totalMs !== null ? ` | TOTAL_TO_FIRST_AUDIO=${sttMsPlus(metrics.sttMs, llmMs, ttsTtfbMs)}ms` : ''}`);
        } else {
            // Every sentence failed to synthesize — nothing got said this turn.
            this._endTurnIfCurrent(myTurn);
            if (this._pendingTransfer) {
                await this._executePendingTransfer();
            }
        }
    }

    /**
     * Queue a call transfer so it runs immediately once the bot finishes
     * speaking its confirmation sentence to the customer.
     * @param {string} destination
     * @param {string} [reason]
     */
    _queueTransfer(destination, reason = '') {
        this._pendingTransfer = { destination, reason };
        console.log(`[PIPELINE:${this.callInfo.callSid}] Transfer queued -> ${destination} (${reason || 'customer request'})`);
    }

    /**
     * Execute the queued call transfer and finish the AI session.
     */
    async _executePendingTransfer() {
        const transfer = this._pendingTransfer;
        this._pendingTransfer = null;
        if (!transfer || !this.onTransferCall) return;

        this._clearSilenceWatchdog();
        this._transferred = true;
        console.log(`[PIPELINE:${this.callInfo.callSid}] Executing call transfer -> ${transfer.destination}`);

        try {
            await this.onTransferCall(transfer.destination, transfer.reason);
            console.log(`[PIPELINE:${this.callInfo.callSid}] Outbound CS call triggered -> ${transfer.destination}. Waiting for bridge...`);
            if (this.onTranscript) {
                this.onTranscript('system', `Dialing CS (${transfer.destination}) to bridge call`);
            }
        } catch (err) {
            console.error(`[PIPELINE:${this.callInfo.callSid}] Call transfer failed:`, err.message);
            await this.resumeFromBridgeFailure(err.message);
        }
    }

    /**
     * Resume the AI conversation if dialing/bridging to CS fails or times out.
     * @param {string} [reason]
     */
    async resumeFromBridgeFailure(reason = '') {
        if (!this._transferred) return;
        console.warn(`[PIPELINE:${this.callInfo.callSid}] Resuming AI after bridge failure: ${reason}`);
        this._transferred = false;
        const myTurn = this._beginTurn();
        await this._respondAndSpeak(
            '(System notice: Connecting the call to customer support could not be completed right now. Apologize briefly in 1 short sentence and ask if you can help with anything else.)',
            myTurn
        );
    }

    /**
     * Start real-time-paced playback (160-byte/20ms frames) with the first
     * synthesized sentence's audio already queued. _queueAudio() appends
     * further sentences as they arrive; the interval keeps running even
     * through a momentarily-empty queue as long as _streamFinished is false,
     * so a slower sentence 2 doesn't get treated as "done" and prematurely
     * stop playback / start the silence watchdog mid-reply.
     */
    _beginStream() {
        this._stopPlayback();
        this.isBotSpeaking = true;
        this._streamFinished = false;

        this._playbackTimer = setInterval(() => {
            if (this._playbackQueue.length === 0) {
                if (this._streamFinished) {
                    this._stopPlayback();
                    if (this._pendingTransfer) {
                        this._executePendingTransfer().catch(err => {
                            console.error(`[PIPELINE:${this.callInfo.callSid}] Transfer handler error:`, err.message);
                        });
                    } else {
                        // Natural completion (not a barge-in interruption) — the bot
                        // just finished talking and is now waiting on the caller.
                        this._startSilenceWatchdog();
                    }
                }
                // else: still waiting on the next sentence's synthesis — send
                // nothing this tick, keep the interval alive.
                return;
            }
            const chunk = this._playbackQueue.shift();
            this.sendAudioToCall(chunk.toString('base64'));
        }, FRAME_MS);
    }

    /**
     * Queue an arbitrarily-sized streamed μ-law chunk while preserving exact
     * 160-byte (20ms @ 8kHz) telephony frame alignment across chunk boundaries.
     * @param {Buffer} chunk
     */
    _queueStreamChunk(chunk) {
        const combined = this._streamRemainder.length > 0
            ? Buffer.concat([this._streamRemainder, chunk])
            : chunk;
        const fullBytes = Math.floor(combined.length / FRAME_BYTES) * FRAME_BYTES;
        for (let offset = 0; offset < fullBytes; offset += FRAME_BYTES) {
            this._playbackQueue.push(combined.subarray(offset, offset + FRAME_BYTES));
        }
        this._streamRemainder = fullBytes < combined.length
            ? Buffer.from(combined.subarray(fullBytes))
            : Buffer.alloc(0);
    }

    /**
     * Pad and flush any leftover (<160 bytes) μ-law tail with silence (0xFF).
     */
    _flushStreamRemainder() {
        if (this._streamRemainder.length === 0) return;
        const padded = Buffer.alloc(FRAME_BYTES, 0xFF);
        this._streamRemainder.copy(padded);
        this._playbackQueue.push(padded);
        this._streamRemainder = Buffer.alloc(0);
    }

    /**
     * Append a synthesized sentence's audio to the currently-streaming queue.
     * @param {Buffer} mulawBuffer
     */
    _queueAudio(mulawBuffer) {
        this._queueStreamChunk(mulawBuffer);
    }

    /**
     * Mark the stream as complete — no more sentences are coming. Playback
     * will stop naturally once the queue drains.
     */
    _finishStream() {
        this._streamFinished = true;
    }

    /**
     * Stop any in-flight audio playback (used on barge-in and call teardown).
     */
    _stopPlayback() {
        if (this._playbackTimer) {
            clearInterval(this._playbackTimer);
            this._playbackTimer = null;
        }
        this._playbackQueue = [];
        this._streamRemainder = Buffer.alloc(0);
        this._streamFinished = true;
        this.isBotSpeaking = false;
    }

    /**
     * Start (or restart) the no-response watchdog. If the caller hasn't said
     * anything by the time it fires, the bot nudges them rather than sitting
     * in dead air — this is a live call, so silence needs to be broken
     * proactively. Cleared as soon as real caller speech starts, or a new
     * turn claims control for any other reason (see _beginTurn()).
     */
    _startSilenceWatchdog() {
        this._clearSilenceWatchdog();
        this._silenceWatchdogTimer = setTimeout(() => {
            this._handleCallerSilence();
        }, SILENCE_WATCHDOG_MS);
    }

    _clearSilenceWatchdog() {
        if (this._silenceWatchdogTimer) {
            clearTimeout(this._silenceWatchdogTimer);
            this._silenceWatchdogTimer = null;
        }
    }

    /**
     * Fired when the caller has gone quiet for SILENCE_WATCHDOG_MS. Proactively
     * speaks again instead of waiting indefinitely. Capped at MAX_SILENCE_RETRIES
     * consecutive nudges so a truly empty line (call not properly hung up,
     * caller stepped away) doesn't have the bot talking to itself forever.
     */
    async _handleCallerSilence() {
        this._silenceRetryCount++;
        if (this._silenceRetryCount > MAX_SILENCE_RETRIES) {
            console.log(`[PIPELINE:${this.callInfo.callSid}] No response after ${MAX_SILENCE_RETRIES} nudges — giving up`);
            return;
        }

        console.log(`[PIPELINE:${this.callInfo.callSid}] No response for ${SILENCE_WATCHDOG_MS}ms — nudging caller (attempt ${this._silenceRetryCount}/${MAX_SILENCE_RETRIES})`);
        const myTurn = this._beginTurn();
        await this._respondAndSpeak(
            '(The customer has not responded for a few seconds. Politely check if they are still on the line and briefly repeat your last question.)',
            myTurn
        );
    }
}

function sttMsPlus(sttMs, llmMs, ttsTtfbMs) {
    return (Number(sttMs) || 0) + (Number(llmMs) || 0) + (Number(ttsTtfbMs) || 0);
}

/**
 * Peak-normalize quiet 8kHz telephony PCM16 audio up toward a healthy level
 * (~22000 on 32768 scale) so STT doesn't mishear soft voices, while capping
 * max gain at 6x so pure background noise isn't over-amplified.
 * @param {Int16Array} pcm16
 * @returns {{ normalized: Int16Array, peak: number, gain: number }}
 */
function normalizePcm16(pcm16) {
    let peak = 0;
    for (let i = 0; i < pcm16.length; i++) {
        const abs = Math.abs(pcm16[i]);
        if (abs > peak) peak = abs;
    }

    if (peak < 500 || peak >= 18000) {
        return { normalized: pcm16, peak, gain: 1 };
    }

    const gain = Math.min(6.0, 22000 / peak);
    const out = new Int16Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) {
        const scaled = Math.round(pcm16[i] * gain);
        out[i] = scaled > 32767 ? 32767 : (scaled < -32768 ? -32768 : scaled);
    }
    return { normalized: out, peak, gain };
}

/**
 * Convert PCM16 Int16Array (8kHz, mono) to WAV Buffer.
 * @param {Int16Array} pcm16
 * @returns {Buffer}
 */
function pcm16ToWav(pcm16) {
    const sampleRate = 8000;
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
    const blockAlign = numChannels * (bitsPerSample / 8);
    const dataSize = pcm16.length * 2;
    const header = Buffer.alloc(44);

    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataSize, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36);
    header.writeUInt32LE(dataSize, 40);

    const pcmBuf = Buffer.alloc(dataSize);
    for (let i = 0; i < pcm16.length; i++) {
        pcmBuf.writeInt16LE(pcm16[i], i * 2);
    }

    return Buffer.concat([header, pcmBuf]);
}

module.exports = { VoicePipeline };
