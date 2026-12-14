/**
 * Per-IP rate limiting on top of Cloudflare `ratelimits` bindings (see wrangler.jsonc).
 * The bindings are optional in `Env`: tests and some local setups do not provide them, and
 * then nothing is limited.
 */

/** Key used when CF-Connecting-IP is absent (local dev): everyone shares one bucket. */
export const LOCAL_RATE_LIMIT_KEY = 'local';

/** First four hextets of an IPv6 address (its /64), handling `::` compression. */
function ipv6Prefix64(ip: string): string | null {
  const bare = (ip.split('%')[0] ?? ip).toLowerCase();
  const halves = bare.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<string>(missing).fill('0'), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':');
}

/** IPv4 as is; IPv6 as its /64 (one household owns the whole /64); fallback constant. */
export function rateLimitKey(cfConnectingIp: string | null | undefined): string {
  const trimmed = cfConnectingIp?.trim();
  if (!trimmed) return LOCAL_RATE_LIMIT_KEY;
  if (!trimmed.includes(':')) return trimmed;
  const prefix = ipv6Prefix64(trimmed);
  return prefix ? `${prefix}::/64` : trimmed;
}

/** True when the request must be rejected with 429. A missing binding never limits. */
export async function isRateLimited(
  binding: RateLimit | undefined,
  cfConnectingIp: string | null | undefined,
): Promise<boolean> {
  if (!binding) return false;
  try {
    const { success } = await binding.limit({ key: rateLimitKey(cfConnectingIp) });
    return !success;
  } catch (error) {
    // Fail open: a limiter outage must not take the game down.
    console.warn('rate limiter failed, allowing request', error);
    return false;
  }
}
