// Fills the static error page. The server (or the client, e.g. after the host
// closed the room) can pass ?title= and ?reason=. Always textContent, never innerHTML.
(function () {
    const params = new URLSearchParams(window.location.search);
    const inRoom = /^\/room\/[^/]+\/?$/.test(window.location.pathname);

    const title = params.get('title')
        || (inRoom ? 'Sala no encontrada' : 'Error 404');
    const message = params.get('reason')
        || (inRoom ? 'La sala que buscas no existe o ha expirado.' : 'La página que buscas no existe');

    document.title = title;
    document.getElementById('errorTitle').textContent = title;
    document.getElementById('errorMessage').textContent = message;
})();
