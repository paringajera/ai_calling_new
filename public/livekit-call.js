/**
 * public/livekit-call.js
 * Browser-based WebRTC voice channel — talk to Dimple directly from the
 * browser mic via LiveKit, instead of a phone call. Server-side this hits
 * the same VoicePipeline (VAD, Groq STT/LLM, Google TTS) used for telephony.
 */

document.addEventListener('DOMContentLoaded', () => {
    const startBtn = document.getElementById('webCallStartBtn');
    const endBtn = document.getElementById('webCallEndBtn');
    const statusBadge = document.getElementById('webCallStatus');
    const audioEl = document.getElementById('webCallAudio');

    let room = null;

    async function startCall() {
        startBtn.disabled = true;
        statusBadge.className = 'badge badge-outline';
        statusBadge.textContent = 'Connecting…';

        try {
            const res = await fetch('/api/livekit/connect?name=' + encodeURIComponent('Web Caller'));
            const data = await res.json();
            if (!data.success) throw new Error(data.error || 'Failed to start call');

            room = new LivekitClient.Room();

            room.on(LivekitClient.RoomEvent.TrackSubscribed, (track) => {
                if (track.kind === LivekitClient.Track.Kind.Audio) {
                    track.attach(audioEl);
                }
            });

            room.on(LivekitClient.RoomEvent.Disconnected, resetUI);

            await room.connect(data.url, data.token);
            await room.localParticipant.setMicrophoneEnabled(true);

            statusBadge.className = 'badge active';
            statusBadge.textContent = 'Connected — talk to Dimple';
            endBtn.disabled = false;
        } catch (err) {
            console.error('[LiveKit] Failed to start web call:', err);
            statusBadge.className = 'badge';
            statusBadge.textContent = 'Failed: ' + err.message;
            startBtn.disabled = false;
        }
    }

    async function endCall() {
        if (room) {
            await room.disconnect();
            room = null;
        }
        audioEl.srcObject = null;
        resetUI();
    }

    function resetUI() {
        startBtn.disabled = false;
        endBtn.disabled = true;
        statusBadge.className = 'badge';
        statusBadge.textContent = 'Not connected';
    }

    startBtn.addEventListener('click', startCall);
    endBtn.addEventListener('click', endCall);
});
