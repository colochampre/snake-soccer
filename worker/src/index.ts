export interface Env {
  /** Static client served from ./public. */
  ASSETS: Fetcher;
  // Stage 2: ROOM / LOBBY Durable Object namespaces.
}

const ROOM_PATH = /^\/room\/[^/]+\/?$/;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/api/geo' && request.method === 'GET') {
      // Cloudflare resolves the country at the edge; lobbyUI.js expects a lowercase code.
      const country = request.cf?.country;
      return json({ country_code: typeof country === 'string' ? country.toLowerCase() : null });
    }

    if (pathname.startsWith('/api/')) {
      return json({ error: 'Not found' }, 404);
    }

    if (pathname === '/room' && request.method === 'POST') {
      // TODO(stage 2): create a Room Durable Object and return its id.
      return json({ error: 'Not implemented' }, 501);
    }

    if (request.method === 'GET' && ROOM_PATH.test(pathname)) {
      // Room existence is checked over the socket in stage 2, so always serve the page.
      // The id is read client-side from location.pathname.
      url.pathname = '/room';
      return env.ASSETS.fetch(new Request(url, request));
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
