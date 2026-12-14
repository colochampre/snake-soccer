/**
 * Security headers for every response the Worker returns (helmet's job in the old Express
 * server). Pure functions so they can be unit tested without a runtime.
 */

/**
 * Content-Security-Policy, built from an inventory of public/*.html and the JS/CSS they load:
 *
 * - script-src: own scripts plus Bootstrap (jsdelivr) and nipplejs (cdnjs). No 'unsafe-inline':
 *   the former inline script in room.html lives in /js/roomInit.js.
 * - style-src: own CSS, Bootstrap/icons/flag-icons (jsdelivr) and the Google Fonts stylesheet.
 *   'unsafe-inline' is required because the HTML uses style="display:none" attributes (and
 *   Bootstrap sets inline styles at runtime). Inline styles cannot run code, so this is an
 *   accepted trade-off; scripts stay strict.
 * - font-src: own fonts, Google Fonts files, and the bootstrap-icons font on jsdelivr.
 * - img-src: own images, flag SVGs from jsdelivr, and data: URIs (Bootstrap inlines SVGs in CSS).
 * - media-src: own sounds.
 * - connect-src: same-origin fetch and WebSocket. CSP3 'self' matches same-host ws:/wss: in
 *   current Chrome, Firefox and Safari. WebRTC STUN traffic is not governed by CSP.
 *
 * The same headers live in public/_headers for static assets (they bypass the Worker); a test
 * keeps both in sync.
 */
export function buildCsp(): string {
  return [
    "default-src 'self'",
    "script-src 'self' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com",
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net",
    "img-src 'self' data: https://cdn.jsdelivr.net",
    "media-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function securityHeaders(): Record<string, string> {
  return {
    'Content-Security-Policy': buildCsp(),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    // Browsers ignore HSTS over plain http, so it is safe to send from `wrangler dev` too.
    'Strict-Transport-Security': 'max-age=31536000',
  };
}

/**
 * Returns a copy of the response with the security headers applied. WebSocket upgrades
 * (101) are returned untouched: re-wrapping would drop the `webSocket` handle.
 */
export function withSecurityHeaders(response: Response): Response {
  if (response.status === 101) return response;
  // Asset responses can have immutable headers: always build a fresh Response.
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(securityHeaders())) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
