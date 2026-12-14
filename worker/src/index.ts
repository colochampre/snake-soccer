import type { Env } from './env';
import { withoutConditionalHeaders } from './headers';
import { isOriginAllowed } from './origin';
import { lobbyStub } from './lobby/stub';
import { ROOM_ID_PATTERN, generateRoomCode, parseRoomConfig } from './room/config';

export { LobbyDO } from './lobby/LobbyDO';
export { RoomDO } from './room/RoomDO';
export type { Env };

const ROOM_PAGE_PATH = /^\/room\/([^/]+)\/?$/;
const WS_LOBBY_PATH = /^\/ws\/lobby$/;
const WS_ROOM_PATH = /^\/ws\/room\/([^/]+)$/;
const MAX_CODE_ATTEMPTS = 5;

// TODO(stage 4): security headers (CSP, HSTS, X-Content-Type-Options, ...) used to come from
// helmet in the Express server. Add them here (or in public/_headers) for HTML responses.

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function roomStub(env: Env, code: string): DurableObjectStub {
  return env.ROOMS.get(env.ROOMS.idFromName(code));
}

/** Serves a static page from the assets binding, optionally overriding the status. */
async function servePage(env: Env, request: Request, path: string, status?: number): Promise<Response> {
  // With a status override a 304 would be re-wrapped as an empty 404/403: never ask for one.
  const headers = status === undefined ? request.headers : withoutConditionalHeaders(request.headers);
  const asset = await env.ASSETS.fetch(new Request(new URL(path, request.url), { headers }));
  // Only a real page is re-labelled; anything else (missing asset, error) passes through.
  if (status === undefined || asset.status === status || asset.status !== 200) return asset;
  return new Response(asset.body, { status, headers: asset.headers });
}

/** POST /room: validate the form, create the Room Durable Object, redirect to it. */
async function createRoom(request: Request, env: Env): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ error: 'Invalid form body' }, 400);
  }
  const config = parseRoomConfig(form);

  // 16M possible codes: collisions are rare but cheap to handle. The room answers 409
  // when the code is taken and we try another.
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    const code = generateRoomCode();
    const response = await roomStub(env, code).fetch('https://room/init', {
      method: 'POST',
      body: JSON.stringify({ id: code, config }),
    });
    if (response.status === 409) continue;
    if (!response.ok) return json({ error: 'Could not create the room' }, 502);
    return Response.redirect(new URL(`/room/${code}`, request.url).toString(), 302);
  }
  return json({ error: 'Could not allocate a room code' }, 503);
}

interface RoomInfo {
  exists: boolean;
  playerCount?: number;
  maxPlayers?: number | null;
  mode?: string;
}

/** GET /room/:id: the room page, the "not found" page, or the "full" error page. */
async function roomPage(request: Request, env: Env, id: string): Promise<Response> {
  const notFound = (): Promise<Response> => servePage(env, request, '/404', 404);
  if (!ROOM_ID_PATTERN.test(id)) return notFound();

  const info = (await (await roomStub(env, id).fetch('https://room/info')).json()) as RoomInfo;
  if (!info.exists) return notFound();

  if (typeof info.maxPlayers === 'number' && (info.playerCount ?? 0) >= info.maxPlayers) {
    const params = new URLSearchParams({
      title: 'Sala llena',
      reason: 'Esta sala ya alcanzó su capacidad máxima de jugadores.',
    });
    return Response.redirect(new URL(`/404.html?${params}`, request.url).toString(), 302);
  }
  return servePage(env, request, '/room');
}

/** The checks every WebSocket route shares: an upgrade request from an allowed origin. */
function upgradeError(request: Request, env: Env): Response | null {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected a WebSocket upgrade', { status: 426 });
  }
  const url = new URL(request.url);
  if (!isOriginAllowed(request.headers.get('Origin'), url.host, env.ALLOWED_ORIGINS)) {
    return new Response('Origin not allowed', { status: 403 });
  }
  return null;
}

/** GET /ws/lobby: validate, then hand the upgrade to the Lobby singleton. */
function lobbySocket(request: Request, env: Env): Response | Promise<Response> {
  return upgradeError(request, env) ?? lobbyStub(env).fetch(request);
}

/** GET /ws/room/:id: validate, then hand the upgrade to the room. */
function roomSocket(request: Request, env: Env, id: string): Response | Promise<Response> {
  const error = upgradeError(request, env);
  if (error) return error;
  if (!ROOM_ID_PATTERN.test(id)) return new Response('Invalid room id', { status: 400 });
  return roomStub(env, id).fetch(request);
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
      return createRoom(request, env);
    }

    if (WS_LOBBY_PATH.test(pathname)) return lobbySocket(request, env);

    const wsMatch = WS_ROOM_PATH.exec(pathname);
    if (wsMatch) return roomSocket(request, env, wsMatch[1] as string);

    const pageMatch = ROOM_PAGE_PATH.exec(pathname);
    if (request.method === 'GET' && pageMatch) {
      return roomPage(request, env, pageMatch[1] as string);
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
