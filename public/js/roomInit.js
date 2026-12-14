// Runs after nickname.js and before roomUI.js: seeds the current user from the stored
// nickname. Lives in its own file so the CSP can forbid inline scripts.
window.currentUser = { username: window.Nickname.get() };
