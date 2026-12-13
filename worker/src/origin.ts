/**
 * WebSocket Origin policy. Browsers always send `Origin`, so this stops other sites from
 * driving a visitor's browser into our rooms. A missing header means a non-browser
 * client (tests, scripts): there is nothing to impersonate.
 */
export function isOriginAllowed(
  origin: string | null,
  host: string,
  allowedOrigins: string | undefined,
): boolean {
  if (origin === null || origin === '') return true;

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  if (originHost === host) return true;

  const allowed = (allowedOrigins ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return allowed.includes(origin) || allowed.includes(originHost);
}
