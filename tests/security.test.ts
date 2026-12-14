import { describe, expect, it, vi } from 'vitest';
import headersFile from '../public/_headers?raw';
import { LOCAL_RATE_LIMIT_KEY, isRateLimited, rateLimitKey } from '../worker/src/ratelimit';
import { buildCsp, securityHeaders, withSecurityHeaders } from '../worker/src/security';

describe('buildCsp', () => {
  const csp = buildCsp();
  const directive = (name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `)) ?? '';

  it('forbids inline scripts', () => {
    expect(directive('script-src')).not.toContain('unsafe-inline');
    expect(directive('script-src')).not.toContain('unsafe-eval');
  });
  it('only allows same-origin connections', () => {
    expect(directive('connect-src')).toBe("connect-src 'self'");
  });
  it('blocks framing, plugins and foreign form targets', () => {
    expect(directive('frame-ancestors')).toContain("'none'");
    expect(directive('object-src')).toContain("'none'");
    expect(directive('form-action')).toContain("'self'");
  });
});

describe('public/_headers', () => {
  it('matches securityHeaders() exactly', () => {
    const lines = headersFile.split(/\r?\n/).filter((l: string) => l.trim() && !l.trim().startsWith('#'));
    expect(lines[0]).toBe('/*');
    const parsed: Record<string, string> = {};
    for (const line of lines.slice(1)) {
      const i = line.indexOf(':');
      parsed[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    expect(parsed).toEqual(securityHeaders());
  });
});

describe('withSecurityHeaders', () => {
  it('adds the headers and keeps status, body and existing headers', async () => {
    const res = withSecurityHeaders(new Response('hi', { status: 404, headers: { 'X-Test': '1' } }));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('hi');
    expect(res.headers.get('x-test')).toBe('1');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('strict-transport-security')).toContain('max-age=');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
  });
  it('works on redirects and on responses with immutable headers', () => {
    const redirect = Response.redirect('https://h/room/abc', 302);
    const res = withSecurityHeaders(redirect);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://h/room/abc');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });
  it('leaves WebSocket upgrades untouched', () => {
    const upgrade = { status: 101, headers: new Headers() } as unknown as Response;
    expect(withSecurityHeaders(upgrade)).toBe(upgrade);
  });
});

describe('rate limiting', () => {
  const binding = (success: boolean) => ({ limit: async () => ({ success }) }) as RateLimit;

  it('falls back to a constant key', () => {
    expect(rateLimitKey(null)).toBe(LOCAL_RATE_LIMIT_KEY);
    expect(rateLimitKey('  ')).toBe(LOCAL_RATE_LIMIT_KEY);
    expect(rateLimitKey(' 203.0.113.7 ')).toBe('203.0.113.7');
  });
  it('keys IPv6 on its /64 prefix', () => {
    expect(rateLimitKey('2001:db8:85a3:1:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:85a3:1::/64');
    expect(rateLimitKey('2001:DB8:0:0:1:2:3:4')).toBe('2001:db8:0:0::/64');
    expect(rateLimitKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(rateLimitKey('2001:db8:1:2::')).toBe('2001:db8:1:2::/64');
    expect(rateLimitKey('::1')).toBe('0:0:0:0::/64');
    expect(rateLimitKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
  });
  it('fails open when the limiter throws', async () => {
    const throwing = { limit: async () => { throw new Error('down'); } } as unknown as RateLimit;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await isRateLimited(throwing, '1.1.1.1')).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  it('limits only when the binding refuses', async () => {
    expect(await isRateLimited(binding(false), '1.1.1.1')).toBe(true);
    expect(await isRateLimited(binding(true), '1.1.1.1')).toBe(false);
  });
  it('never limits without a binding', async () => {
    expect(await isRateLimited(undefined, '1.1.1.1')).toBe(false);
  });
  it('keys the binding by IP', async () => {
    let seen = '';
    await isRateLimited({ limit: async ({ key }: { key: string }) => ((seen = key), { success: true }) } as RateLimit, '9.9.9.9');
    expect(seen).toBe('9.9.9.9');
  });
});
