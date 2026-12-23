// public/configuration.js
// Manages Caller Lookup API, CS Call Bridge, Smartflo, Voice Providers, and Base Prompt.

document.addEventListener('DOMContentLoaded', () => {
    const saveToast = document.getElementById('saveToast');
    const saveAllBtn = document.getElementById('saveAllBtn');
    const saveAllBottomBtn = document.getElementById('saveAllBottomBtn');
    const savePromptBtn = document.getElementById('savePromptBtn');

    // CS Bridge inputs
    const cbEnabled = document.getElementById('cbEnabled');
    const cbDefaultNumber = document.getElementById('cbDefaultNumber');
    const cbRingTimeoutSec = document.getElementById('cbRingTimeoutSec');
    const cbCallTimeoutSec = document.getElementById('cbCallTimeoutSec');
    const cbWaitTimeoutMs = document.getElementById('cbWaitTimeoutMs');
    const cbAutoHangupPeer = document.getElementById('cbAutoHangupPeer');
    const cbTriggerHint = document.getElementById('cbTriggerHint');
    const bridgeStatusBadge = document.getElementById('bridgeStatusBadge');

    // Smartflo inputs
    const sfCallerId = document.getElementById('sfCallerId');
    const sfApiKey = document.getElementById('sfApiKey');
    const sfToken = document.getElementById('sfToken');
    const sfApiKeyHint = document.getElementById('sfApiKeyHint');
    const sfTokenHint = document.getElementById('sfTokenHint');
    const clearApiKeyBtn = document.getElementById('clearApiKeyBtn');
    const clearTokenBtn = document.getElementById('clearTokenBtn');
    const smartfloStatusBadge = document.getElementById('smartfloStatusBadge');

    // Voice & AI inputs
    const vcLlmProvider = document.getElementById('vcLlmProvider');
    const vcSttProvider = document.getElementById('vcSttProvider');
    const vcGroqSttModel = document.getElementById('vcGroqSttModel');
    const vcTtsProvider = document.getElementById('vcTtsProvider');
    const vcCartesiaVoiceId = document.getElementById('vcCartesiaVoiceId');
    const vcCartesiaLanguage = document.getElementById('vcCartesiaLanguage');
    const vcSarvamSpeaker = document.getElementById('vcSarvamSpeaker');
    const vcSarvamLang = document.getElementById('vcSarvamLang');
    const vcSarvamPace = document.getElementById('vcSarvamPace');

    // VAD & Noise Cancellation inputs
    const vadSilenceMs = document.getElementById('vadSilenceMs');
    const vadSilenceThreshold = document.getElementById('vadSilenceThreshold');
    const vadNoiseMargin = document.getElementById('vadNoiseMargin');
    const vadConfirmChunks = document.getElementById('vadConfirmChunks');
    const vadBargeInRms = document.getElementById('vadBargeInRms');
    const vadBargeInMargin = document.getElementById('vadBargeInMargin');
    const vadBargeInChunks = document.getElementById('vadBargeInChunks');
    const vadPresetBadge = document.getElementById('vadPresetBadge');
    const vadPresetBtns = document.querySelectorAll('.vad-preset-btn');

    const VAD_PRESETS = {
        quiet: {
            label: 'Quiet Office',
            silenceMs: 400,
            silenceThreshold: 180,
            noiseMargin: 2.2,
            confirmChunks: 3,
            bargeInRmsThreshold: 450,
            bargeInNoiseMargin: 2.8,
            bargeInConfirmChunks: 3
        },
        normal: {
            label: 'Normal Mobile',
            silenceMs: 450,
            silenceThreshold: 200,
            noiseMargin: 2.5,
            confirmChunks: 3,
            bargeInRmsThreshold: 500,
            bargeInNoiseMargin: 3.0,
            bargeInConfirmChunks: 3
        },
        noisy: {
            label: 'Noisy Traffic',
            silenceMs: 550,
            silenceThreshold: 350,
            noiseMargin: 3.5,
            confirmChunks: 5,
            bargeInRmsThreshold: 800,
            bargeInNoiseMargin: 4.0,
            bargeInConfirmChunks: 5
        }
    };

    const VAD_FIELD_MAP = [
        ['vadSilenceMs', 'silenceMs'],
        ['vadSilenceThreshold', 'silenceThreshold'],
        ['vadNoiseMargin', 'noiseMargin'],
        ['vadConfirmChunks', 'confirmChunks'],
        ['vadBargeInRms', 'bargeInRmsThreshold'],
        ['vadBargeInMargin', 'bargeInNoiseMargin'],
        ['vadBargeInChunks', 'bargeInConfirmChunks']
    ];

    function syncVadRangesFromNumbers() {
        VAD_FIELD_MAP.forEach(([id]) => {
            const numEl = document.getElementById(id);
            const rangeEl = document.getElementById(id + 'Range');
            if (numEl && rangeEl) {
                const min = Number(rangeEl.min);
                const max = Number(rangeEl.max);
                const val = Number(numEl.value);
                if (Number.isFinite(val)) {
                    rangeEl.value = Math.min(max, Math.max(min, val));
                }
            }
        });
        updateVadPresetHighlight();
    }

    function updateVadPresetHighlight() {
        let matchedKey = null;
        for (const [key, preset] of Object.entries(VAD_PRESETS)) {
            const isMatch = VAD_FIELD_MAP.every(([id, prop]) => {
                const numEl = document.getElementById(id);
                return numEl && Math.abs(Number(numEl.value) - Number(preset[prop])) < 0.01;
            });
            if (isMatch) {
                matchedKey = key;
                break;
            }
        }
        vadPresetBtns.forEach(btn => {
            btn.classList.toggle('active', btn.dataset.preset === matchedKey);
        });
        if (vadPresetBadge) {
            vadPresetBadge.textContent = matchedKey ? VAD_PRESETS[matchedKey].label : 'Custom';
        }
    }

    // Prompt & Testers
    const systemPromptArea = document.getElementById('systemPromptArea');
    const promptStatusBadge = document.getElementById('promptStatusBadge');
    const testCallNumber = document.getElementById('testCallNumber');
    const testCallBtn = document.getElementById('testCallBtn');
    const testCallResult = document.getElementById('testCallResult');

    let clearApiKeyFlag = false;
    let clearTokenFlag = false;
    let toastTimer = null;

    function redirectIfUnauthenticated(res) {
        if (res.status === 401) {
            window.location.href = 'login.html';
            return true;
        }
        return false;
    }

    function showToast(message, isError = false) {
        clearTimeout(toastTimer);
        saveToast.textContent = message;
        saveToast.className = `config-toast ${isError ? 'error' : 'success'}`;
        toastTimer = setTimeout(() => {
            saveToast.className = 'config-toast';
        }, 4500);
    }

    function updateStatusBadges() {
        bridgeStatusBadge.textContent = cbEnabled.checked ? 'Enabled' : 'Disabled';
        bridgeStatusBadge.className = `badge ${cbEnabled.checked ? 'active' : ''}`;
    }

    function applyConfigToForm(cfg) {
        const cb = cfg.csBridge || {};
        cbEnabled.checked = cb.enabled !== false;
        cbDefaultNumber.value = cb.defaultNumber || '';
        cbRingTimeoutSec.value = cb.ringTimeoutSec || 35;
        cbCallTimeoutSec.value = cb.callTimeoutSec || 300;
        cbWaitTimeoutMs.value = cb.waitTimeoutMs || 45000;
        cbAutoHangupPeer.checked = cb.autoHangupPeer !== false;
        cbTriggerHint.value = cb.triggerHint || '';

        const sf = cfg.smartflo || {};
        sfCallerId.value = sf.callerId || '';
        sfApiKey.value = '';
        sfToken.value = '';
        clearApiKeyFlag = false;
        clearTokenFlag = false;

        sfApiKeyHint.textContent = sf.hasApiKey
            ? `Configured (${sf.apiKeyMasked}). Enter a new value only to override.`
            : 'Not set in config or .env.';
        sfTokenHint.textContent = sf.hasToken
            ? `Configured (${sf.tokenMasked}). Enter a new value only to override.`
            : 'Not set in config or .env.';

        smartfloStatusBadge.textContent = (sf.callerId && sf.hasApiKey && sf.hasToken) ? 'Configured' : 'Incomplete';

        const vc = cfg.voice || {};
        vcLlmProvider.value = vc.llmProvider || 'groq';
        vcSttProvider.value = vc.sttProvider || 'groq';
        vcGroqSttModel.value = vc.groqSttModel || 'whisper-large-v3';
        vcTtsProvider.value = vc.ttsProvider || 'cartesia';
        vcCartesiaVoiceId.value = vc.cartesiaVoiceId || '';
        vcCartesiaLanguage.value = vc.cartesiaLanguage || 'hi';
        vcSarvamSpeaker.value = vc.sarvamSpeaker || 'shubh';
        vcSarvamLang.value = vc.sarvamLanguageCode || 'hi-IN';
        vcSarvamPace.value = vc.sarvamPace || 1;

        const vd = cfg.vad || {};
        vadSilenceMs.value = vd.silenceMs ?? 450;
        vadSilenceThreshold.value = vd.silenceThreshold ?? 200;
        vadNoiseMargin.value = vd.noiseMargin ?? 2.5;
        vadConfirmChunks.value = vd.confirmChunks ?? 3;
        vadBargeInRms.value = vd.bargeInRmsThreshold ?? 500;
        vadBargeInMargin.value = vd.bargeInNoiseMargin ?? 3.0;
        vadBargeInChunks.value = vd.bargeInConfirmChunks ?? 3;
        syncVadRangesFromNumbers();

        updateStatusBadges();
    }

    function collectConfigPayload() {
        return {
            csBridge: {
                enabled: cbEnabled.checked,
                defaultNumber: cbDefaultNumber.value.replace(/[^\d]/g, ''),
                ringTimeoutSec: Number(cbRingTimeoutSec.value) || 35,
                callTimeoutSec: Number(cbCallTimeoutSec.value) || 300,
                waitTimeoutMs: Number(cbWaitTimeoutMs.value) || 45000,
                autoHangupPeer: cbAutoHangupPeer.checked,
                triggerHint: cbTriggerHint.value.trim()
            },
            smartflo: {
                callerId: sfCallerId.value.trim(),
                apiKey: sfApiKey.value.trim(),
                token: sfToken.value.trim(),
                clearApiKey: clearApiKeyFlag,
                clearToken: clearTokenFlag
            },
            voice: {
                llmProvider: vcLlmProvider.value,
                sttProvider: vcSttProvider.value,
                groqSttModel: vcGroqSttModel.value,
                ttsProvider: vcTtsProvider.value,
                cartesiaVoiceId: vcCartesiaVoiceId.value.trim(),
                cartesiaLanguage: vcCartesiaLanguage.value.trim(),
                sarvamSpeaker: vcSarvamSpeaker.value.trim(),
                sarvamLanguageCode: vcSarvamLang.value.trim(),
                sarvamPace: Number(vcSarvamPace.value) || 1
            },
            vad: {
                silenceMs: Number(vadSilenceMs.value) || 450,
                silenceThreshold: Number(vadSilenceThreshold.value) || 200,
                noiseMargin: Number(vadNoiseMargin.value) || 2.5,
                confirmChunks: Number(vadConfirmChunks.value) || 3,
                bargeInRmsThreshold: Number(vadBargeInRms.value) || 500,
                bargeInNoiseMargin: Number(vadBargeInMargin.value) || 3.0,
                bargeInConfirmChunks: Number(vadBargeInChunks.value) || 3
            }
        };
    }

    async function loadAll() {
        try {
            const [cfgRes, promptRes] = await Promise.all([
                fetch('/api/config'),
                fetch('/api/prompt')
            ]);
            if (redirectIfUnauthenticated(cfgRes) || redirectIfUnauthenticated(promptRes)) return;

            const cfgData = await cfgRes.json();
            if (!cfgData.success) throw new Error(cfgData.error || 'Failed to load configuration');
            applyConfigToForm(cfgData.config);

            const promptData = await promptRes.json();
            if (promptData.success) {
                systemPromptArea.value = promptData.prompt || '';
                promptStatusBadge.textContent = 'Loaded';
            }
        } catch (err) {
            console.error('[CONFIG] Load failed:', err);
            showToast('Failed to load configuration: ' + err.message, true);
        }
    }

    async function savePromptOnly() {
        promptStatusBadge.textContent = 'Saving...';
        const res = await fetch('/api/prompt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: systemPromptArea.value })
        });
        if (redirectIfUnauthenticated(res)) return false;
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to save prompt');
        promptStatusBadge.textContent = 'Saved';
        return true;
    }

    async function saveAllSettings() {
        saveAllBtn.disabled = true;
        saveAllBottomBtn.disabled = true;
        try {
            const payload = collectConfigPayload();
            const res = await fetch('/api/config', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (redirectIfUnauthenticated(res)) return;
            const data = await res.json();
            if (!data.success) throw new Error(data.error || 'Failed to save configuration');

            await savePromptOnly();
            applyConfigToForm(data.config);
            showToast('Configuration & prompt saved!');
        } catch (err) {
            console.error('[CONFIG] Save failed:', err);
            showToast('Save error: ' + err.message, true);
        } finally {
            saveAllBtn.disabled = false;
            saveAllBottomBtn.disabled = false;
        }
    }

    cbEnabled.addEventListener('change', updateStatusBadges);

    // Preset buttons
    vadPresetBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const preset = VAD_PRESETS[btn.dataset.preset];
            if (!preset) return;
            VAD_FIELD_MAP.forEach(([id, prop]) => {
                const numEl = document.getElementById(id);
                if (numEl) numEl.value = preset[prop];
            });
            syncVadRangesFromNumbers();
            showToast(`Applied "${preset.label}" preset — click Save to persist.`);
        });
    });

    // Two-way sync between range sliders and number inputs
    VAD_FIELD_MAP.forEach(([id]) => {
        const numEl = document.getElementById(id);
        const rangeEl = document.getElementById(id + 'Range');
        if (rangeEl && numEl) {
            rangeEl.addEventListener('input', () => {
                numEl.value = rangeEl.value;
                updateVadPresetHighlight();
            });
            numEl.addEventListener('input', () => {
                syncVadRangesFromNumbers();
            });
        }
    });

    // Fine-tune - / + buttons
    document.querySelectorAll('.slider-step-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const targetId = btn.dataset.target;
            const dir = Number(btn.dataset.dir) || 0;
            const numEl = document.getElementById(targetId);
            if (!numEl) return;

            const step = Number(numEl.step) || 1;
            const min = numEl.min !== '' ? Number(numEl.min) : -Infinity;
            const max = numEl.max !== '' ? Number(numEl.max) : Infinity;
            const cur = Number(numEl.value) || 0;
            const decimals = (String(step).split('.')[1] || '').length;
            const next = Math.min(max, Math.max(min, Number((cur + dir * step).toFixed(decimals))));
            numEl.value = next;
            syncVadRangesFromNumbers();
        });
    });

    clearApiKeyBtn.addEventListener('click', () => {
        sfApiKey.value = '';
        clearApiKeyFlag = true;
        sfApiKeyHint.textContent = 'Will revert to .env SMARTFLO_API_KEY on save.';
    });

    clearTokenBtn.addEventListener('click', () => {
        sfToken.value = '';
        clearTokenFlag = true;
        sfTokenHint.textContent = 'Will revert to .env SMARTFLO_TOKEN on save.';
    });

    saveAllBtn.addEventListener('click', saveAllSettings);
    saveAllBottomBtn.addEventListener('click', saveAllSettings);

    savePromptBtn.addEventListener('click', async () => {
        try {
            await savePromptOnly();
            showToast('System prompt saved!');
        } catch (err) {
            showToast('Prompt save error: ' + err.message, true);
        }
    });

    testCallBtn.addEventListener('click', async () => {
        const customerNumber = testCallNumber.value.trim();
        if (!customerNumber) {
            showToast('Enter a phone number to test call', true);
            return;
        }
        testCallBtn.disabled = true;
        testCallResult.style.display = 'block';
        testCallResult.textContent = 'Triggering Smartflo click-to-call...';

        try {
            const res = await fetch('/api/config/test-click-to-call', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ customerNumber })
            });
            if (redirectIfUnauthenticated(res)) return;
            const data = await res.json();
            testCallResult.textContent = JSON.stringify(data, null, 2);
        } catch (err) {
            testCallResult.textContent = 'Error: ' + err.message;
        } finally {
            testCallBtn.disabled = false;
        }
    });

    document.getElementById('logoutBtn').addEventListener('click', async () => {
        try {
            await fetch('/api/logout', { method: 'POST' });
        } catch (err) {
            console.error('[LOGOUT] Failed:', err);
        }
        window.location.href = 'login.html';
    });

    loadAll();
});
