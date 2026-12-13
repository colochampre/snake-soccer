// Client-side nickname storage and validation (the server validates again on join-room)
(function () {
    const STORAGE_KEY = 'snakeSoccer.nickname';
    const RULES_MESSAGE = 'El apodo debe tener entre 2 y 16 caracteres: letras, números, espacios, _ o -.';

    function normalize(raw) {
        return String(raw || '').replace(/\s+/g, ' ').trim();
    }

    function isValid(raw) {
        const nickname = normalize(raw);
        return nickname.length >= 2 && nickname.length <= 16 && /^[\p{L}\p{N} _-]+$/u.test(nickname);
    }

    function get() {
        try {
            const stored = normalize(localStorage.getItem(STORAGE_KEY));
            return isValid(stored) ? stored : '';
        } catch (e) {
            return '';
        }
    }

    function set(raw) {
        const nickname = normalize(raw);
        try {
            localStorage.setItem(STORAGE_KEY, nickname);
        } catch (e) {
            // Storage unavailable: the nickname only lives for this page
        }
        return nickname;
    }

    window.Nickname = { get, set, isValid, normalize, RULES_MESSAGE };
})();
