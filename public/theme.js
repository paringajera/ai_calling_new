// public/theme.js
// Applies saved Dark/Light theme before first paint and wires the #themeToggleBtn.
(function () {
    const STORAGE_KEY = 'voice-ai-admin-theme';

    function getSavedTheme() {
        try {
            const saved = localStorage.getItem(STORAGE_KEY);
            if (saved === 'light' || saved === 'dark') return saved;
        } catch (e) { /* ignore storage errors */ }
        return 'dark';
    }

    function applyTheme(theme) {
        const next = theme === 'light' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        return next;
    }

    function updateButton(btn, theme) {
        if (!btn) return;
        const isLight = theme === 'light';
        btn.setAttribute('aria-pressed', String(isLight));
        btn.title = isLight ? 'Switch to Dark Mode' : 'Switch to Light Mode';
        btn.innerHTML = isLight
            ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg><span>Dark</span>`
            : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg><span>Light</span>`;
    }

    // Apply immediately in <head> so there is no flash on load
    let currentTheme = applyTheme(getSavedTheme());

    document.addEventListener('DOMContentLoaded', () => {
        const btn = document.getElementById('themeToggleBtn');
        if (!btn) return;
        updateButton(btn, currentTheme);

        btn.addEventListener('click', () => {
            currentTheme = applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
            try {
                localStorage.setItem(STORAGE_KEY, currentTheme);
            } catch (e) { /* ignore storage errors */ }
            updateButton(btn, currentTheme);
        });
    });
})();
