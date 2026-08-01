// public/control-panel.js
// Control Panel: browse the daily call-history Excel logs written by the
// server (logs/callLogger.js) via the /api/call-history* endpoints.

document.addEventListener('DOMContentLoaded', () => {
    const dateSelect = document.getElementById('dateSelect');
    const refreshBtn = document.getElementById('refreshBtn');
    const tableBody = document.getElementById('historyTableBody');
    const emptyState = document.getElementById('emptyState');

    const modal = document.getElementById('detailsModal');
    const modalBody = document.getElementById('detailsModalBody');
    const modalCloseBtn = document.getElementById('modalCloseBtn');

    function todayKey() {
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    // Escape untrusted text (phone numbers, STT transcript content) before
    // it's placed into innerHTML.
    function escapeHtml(value) {
        const div = document.createElement('div');
        div.textContent = value == null ? '' : String(value);
        return div.innerHTML;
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

    async function loadDates() {
        let dates = [];
        try {
            const res = await fetch('/api/call-history/dates');
            if (redirectIfUnauthenticated(res)) return;
            const data = await res.json();
            if (data.success) dates = data.dates;
        } catch (err) {
            console.error('[CONTROL PANEL] Failed to load available dates:', err);
        }

        if (!dates.includes(todayKey())) dates.unshift(todayKey());

        dateSelect.innerHTML = '';
        dates.forEach(d => {
            const opt = document.createElement('option');
            opt.value = d;
            opt.textContent = d === todayKey() ? `${d} (Today)` : d;
            dateSelect.appendChild(opt);
        });
    }

    async function loadHistory(dateStr) {
        tableBody.innerHTML = '';
        emptyState.style.display = 'none';
        try {
            const res = await fetch('/api/call-history?date=' + encodeURIComponent(dateStr));
            if (redirectIfUnauthenticated(res)) return;
            const data = await res.json();
            if (!data.success) throw new Error(data.error || 'Failed to load call history');
            renderRows(data.calls || []);
        } catch (err) {
            console.error('[CONTROL PANEL] Failed to load call history:', err);
            emptyState.textContent = 'Failed to load call history.';
            emptyState.style.display = 'block';
        }
    }

    function renderRows(calls) {
        if (!calls.length) {
            emptyState.textContent = 'No calls recorded for this date.';
            emptyState.style.display = 'block';
            return;
        }

        calls.forEach((call, idx) => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td>${escapeHtml(call.from)}</td>
                <td>${escapeHtml(call.to)}</td>
                <td class="metric-value code">${escapeHtml(call.streamSid)}</td>
                <td>${escapeHtml(call.duration)}</td>
                <td><button class="btn btn-preset view-btn" data-idx="${idx}">View Conversation</button></td>
            `;
            tableBody.appendChild(tr);
        });

        tableBody.querySelectorAll('.view-btn').forEach(btn => {
            btn.addEventListener('click', () => openDetails(calls[Number(btn.dataset.idx)]));
        });
    }

    function openDetails(call) {
        modalBody.innerHTML = `
            <div class="detail-grid">
                <div class="metric"><span class="metric-label">Caller (From)</span><span class="metric-value">${escapeHtml(call.from)}</span></div>
                <div class="metric"><span class="metric-label">Recipient (To)</span><span class="metric-value">${escapeHtml(call.to)}</span></div>
                <div class="metric"><span class="metric-label">Stream SID</span><span class="metric-value code">${escapeHtml(call.streamSid)}</span></div>
                <div class="metric"><span class="metric-label">Call SID</span><span class="metric-value code">${escapeHtml(call.callSid)}</span></div>
                <div class="metric"><span class="metric-label">Start Time</span><span class="metric-value">${escapeHtml(call.startTime)}</span></div>
                <div class="metric"><span class="metric-label">Duration</span><span class="metric-value">${escapeHtml(call.duration)}</span></div>
            </div>
        `;
        const convoHeader = document.createElement('h3');
        convoHeader.textContent = 'Conversation';
        convoHeader.style.margin = '1.2rem 0 0.6rem';
        modalBody.appendChild(convoHeader);

        const convoEl = document.createElement('pre');
        convoEl.className = 'conversation-text';
        convoEl.textContent = call.conversation || '(No conversation captured)';
        modalBody.appendChild(convoEl);

        modal.classList.add('open');
    }

    function closeModal() {
        modal.classList.remove('open');
    }

    modalCloseBtn.addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeModal();
    });

    dateSelect.addEventListener('change', () => loadHistory(dateSelect.value));
    refreshBtn.addEventListener('click', () => loadHistory(dateSelect.value));

    document.getElementById('logoutBtn').addEventListener('click', async () => {
        try {
            await fetch('/api/logout', { method: 'POST' });
        } catch (err) {
            console.error('[LOGOUT] Request failed:', err);
        }
        window.location.href = 'login.html';
    });

    (async () => {
        await loadDates();
        dateSelect.value = todayKey();
        loadHistory(dateSelect.value);
    })();
});
