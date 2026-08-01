/**
 * voice/livekitBot.js
 * Bridges a LiveKit WebRTC room to the existing VoicePipeline (VAD, Groq
 * STT/LLM, Google TTS) — the same pipeline used for telephony calls, just
 * with the transport swapped from telephony-WSS-mulaw to LiveKit audio
 * tracks. "Dimple" joins the room as a bot participant, publishes her
 * synthesized voice as a track, and feeds the caller's subscribed track
 * into the same VAD/barge-in pipeline used on the phone.
 */

const {
    Room,
    RoomEvent,
    AudioSource,
    AudioStream,
    AudioFrame,
    LocalAudioTrack,
    TrackPublishOptions,
    TrackSource,
    TrackKind
} = require('@livekit/rtc-node');
const { AccessToken } = require('livekit-server-sdk');
const { VoicePipeline } = require('./pipeline');
const { mulawDecode, mulawEncode } = require('./mulaw');
const callLogger = require('../logs/callLogger');

const SAMPLE_RATE = 8000; // matches the pipeline's telephony-native rate — no resampling needed
const NUM_CHANNELS = 1;
const FRAME_MS = 20; // standard G.711 frame size, consistent with the telephony transport

/**
 * Mint a LiveKit access token.
 * @param {string} identity
 * @param {string} roomName
 * @param {Object} [opts]
 * @param {string} [opts.name]
 * @returns {Promise<string>}
 */
async function mintToken(identity, roomName, opts = {}) {
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    if (!apiKey || !apiSecret) throw new Error('LIVEKIT_API_KEY / LIVEKIT_API_SECRET are not set in .env');

    const at = new AccessToken(apiKey, apiSecret, {
        identity,
        name: opts.name || identity,
        ttl: '15m'
    });
    at.addGrant({ room: roomName, roomJoin: true, canPublish: true, canSubscribe: true });
    return at.toJwt();
}

/**
 * Connect "Dimple" into a LiveKit room as a bot participant and bridge the
 * caller's audio to/from a VoicePipeline instance.
 * @param {string} roomName
 * @param {string} [callerName]
 * @returns {Promise<{ room: Room, pipeline: VoicePipeline }>}
 */
async function startLiveKitBot(roomName, callerName = 'Web Caller') {
    const url = process.env.LIVEKIT_URL;
    if (!url) throw new Error('LIVEKIT_URL is not set in .env');

    const token = await mintToken('dimple-agent', roomName, { name: 'Dimple' });

    const room = new Room();
    await room.connect(url, token, { autoSubscribe: true, dynacast: false });

    // Publish Dimple's outgoing voice as a track the browser subscribes to.
    const source = new AudioSource(SAMPLE_RATE, NUM_CHANNELS);
    const track = LocalAudioTrack.createAudioTrack('dimple-voice', source);
    await room.localParticipant.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));

    const startTime = new Date();
    const transcript = [];

    const pipeline = new VoicePipeline(
        { callSid: roomName, from: callerName, to: 'Dimple (Web Agent)', streamSid: roomName },
        (base64Payload) => {
            const pcm16 = mulawDecode(Buffer.from(base64Payload, 'base64'));
            const frame = new AudioFrame(pcm16, SAMPLE_RATE, NUM_CHANNELS, pcm16.length);
            source.captureFrame(frame).catch(err => {
                console.error(`[LIVEKIT:${roomName}] captureFrame error:`, err.message);
            });
        },
        (role, text) => {
            transcript.push({ role, text });
        }
    );

    // Greet as soon as the caller joins — same as the phone pipeline, which
    // speaks first rather than waiting for the caller to talk or for their
    // mic track to finish publishing.
    let greeted = false;
    room.on(RoomEvent.ParticipantConnected, (participant) => {
        console.log(`[LIVEKIT:${roomName}] ${participant.identity} joined`);
        if (greeted) return;
        greeted = true;
        pipeline.start().catch(err => {
            console.error(`[LIVEKIT:${roomName}] Greeting failed:`, err.message);
        });
    });

    room.on(RoomEvent.TrackSubscribed, (remoteTrack, publication, participant) => {
        if (remoteTrack.kind !== TrackKind.KIND_AUDIO) return;

        console.log(`[LIVEKIT:${roomName}] Subscribed to ${participant.identity}'s audio track`);

        (async () => {
            const stream = new AudioStream(remoteTrack, { sampleRate: SAMPLE_RATE, numChannels: NUM_CHANNELS, frameSizeMs: FRAME_MS });
            for await (const frame of stream) {
                const mulawBuf = mulawEncode(frame.data);
                pipeline.processAudioChunk(mulawBuf.toString('base64'));
            }
        })().catch(err => {
            console.error(`[LIVEKIT:${roomName}] Audio stream error:`, err.message);
        });
    });

    // Guard against double cleanup: room.disconnect() below fires this same
    // room's own Disconnected event, which would otherwise re-enter cleanup().
    let cleanedUp = false;
    const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        pipeline.destroy();
        room.disconnect().catch(() => {});
        console.log(`[LIVEKIT:${roomName}] Bot disconnected, pipeline destroyed`);

        callLogger.appendCallRecord({
            from: callerName,
            to: 'Dimple (Web Agent)',
            streamSid: roomName,
            callSid: roomName,
            startTime,
            endTime: new Date(),
            transcript
        }).catch(err => {
            console.error(`[LIVEKIT:${roomName}] Failed to persist call record:`, err.message);
        });
    };

    room.on(RoomEvent.ParticipantDisconnected, () => {
        if (room.remoteParticipants.size === 0) cleanup();
    });
    room.on(RoomEvent.Disconnected, cleanup);

    console.log(`[LIVEKIT:${roomName}] Dimple joined the room`);
    return { room, pipeline };
}

module.exports = { startLiveKitBot, mintToken };
