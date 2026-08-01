// public/login.js
// Posts credentials to /api/login. On success the server sets an HttpOnly
// session cookie and this just redirects — the cookie is what actually
// gates every protected page/API/WS from here on.

document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('loginForm');
    const errorEl = document.getElementById('loginError');
    const loginBtn = document.getElementById('loginBtn');
    const usernameEl = document.getElementById('username');
    const passwordEl = document.getElementById('password');

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorEl.textContent = '';
        loginBtn.disabled = true;
        loginBtn.textContent = 'Signing in...';

        try {
            const res = await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: usernameEl.value, password: passwordEl.value })
            });
            const data = await res.json();

            if (data.success) {
                window.location.href = 'index.html';
                return;
            }
            errorEl.textContent = data.error || 'Invalid username or password';
        } catch (err) {
            console.error('[LOGIN] Request failed:', err);
            errorEl.textContent = 'Network error — please try again.';
        } finally {
            loginBtn.disabled = false;
            loginBtn.textContent = 'Sign In';
        }
    });
});
