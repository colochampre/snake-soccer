/**
 * Singleton Durable Object holding the public room list. Rooms report to it over internal
 * stub calls (/upsert, /remove); lobby browsers subscribe through /ws/lobby and receive
 * `rooms-updated` on connect and on every change.
 *
 * The internal paths are never routed by the public Worker (see index.ts).
 */
import {
  CLOSE_CODE,
  MAX_MESSAGE_BYTES,
  MAX_SOCKETS_PER_LOBBY,
  PROTOCOL_VERSION,
  RATE_LIMIT,
} from '../../../shared/protocol';
import type { Env } from '../env';
import { encode, refuseProtocolMismatch, refuseSocket, utf8Bytes } from '../ws';
import {
  listRooms,
  nextPruneAt,
  parseSummary,
  pruneStale,
  removeRoom,
  sameSummary,
  upsertRoom,
  type LobbyEntry,
  type LobbyState,
} from './logic';

const STORAGE_KEY = 'rooms';

export class LobbyDO implements DurableObject {
  private rooms: LobbyState = new Map();
  /** Message timestamps per socket. In memory only: a reset after hibernation is harmless. */
  private recent = new WeakMap<WebSocket, number[]>();

  constructor(
    private readonly ctx: DurableObjectState,
    _env: Env,
  ) {
    void this.ctx.blockConcurrencyWhile(async () => {
      this.rooms = (await this.ctx.storage.get<Map<string, LobbyEntry>>(STORAGE_KEY)) ?? new Map();
    });
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === 'POST' && pathname === '/upsert') return this.upsert(request);
    if (request.method === 'POST' && pathname === '/remove') return this.remove(request);
    if (pathname === '/ws/lobby') return this.upgrade(request);
    return new Response('Not found', { status: 404 });
  }

  // --- Internal: called by RoomDO ------------------------------------------

  private async upsert(request: Request): Promise<Response> {
    const summary = parseSummary(await request.json().catch(() => null));
    if (summary === null) return new Response('Invalid summary', { status: 400 });
    const previous = this.rooms.get(summary.id);
    this.rooms = upsertRoom(this.rooms, summary, Date.now());
    await this.persist();
    // A heartbeat only refreshes updatedAt: nobody needs to hear about it
    if (!previous || !sameSummary(previous.summary, summary)) this.broadcast();
    return new Response(null, { status: 204 });
  }

  private async remove(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
    if (typeof body?.id !== 'string') return new Response('Invalid id', { status: 400 });
    const next = removeRoom(this.rooms, body.id);
    if (next !== this.rooms) {
      this.rooms = next;
      await this.persist();
      this.broadcast();
    }
    return new Response(null, { status: 204 });
  }

  // --- WebSocket (Hibernation API) -------------------------------------------

  private upgrade(request: Request): Response {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    if (new URL(request.url).searchParams.get('v') !== String(PROTOCOL_VERSION)) {
      return refuseProtocolMismatch();
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS_PER_LOBBY) {
      return refuseSocket(
        { event: 'error', data: { code: 'room-busy', message: 'Demasiadas conexiones en el lobby.' } },
        CLOSE_CODE.ROOM_BUSY,
      );
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.send(encode({ event: 'welcome', data: { playerId: crypto.randomUUID() } }));
    server.send(encode({ event: 'rooms-updated', data: listRooms(this.rooms) }));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Lobby clients never send anything meaningful: enforce the limits, ignore the content. */
  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    if (typeof raw !== 'string') return ws.close(CLOSE_CODE.UNSUPPORTED, 'Text frames only');
    if (raw.length > MAX_MESSAGE_BYTES || utf8Bytes(raw) > MAX_MESSAGE_BYTES) {
      return ws.close(CLOSE_CODE.TOO_BIG, 'Message too large');
    }
    const now = Date.now();
    const marks = (this.recent.get(ws) ?? []).filter((t) => now - t < RATE_LIMIT.windowMs);
    marks.push(now);
    this.recent.set(ws, marks);
    if (marks.length > RATE_LIMIT.messages) ws.close(CLOSE_CODE.RATE_LIMITED, 'Too many messages');
  }

  // --- Alarm: prune rooms that stopped reporting -----------------------------

  async alarm(): Promise<void> {
    const next = pruneStale(this.rooms, Date.now());
    if (next !== this.rooms) {
      this.rooms = next;
      this.broadcast();
    }
    await this.persist();
  }

  // --- Internals -----------------------------------------------------------

  private broadcast(): void {
    const frame = encode({ event: 'rooms-updated', data: listRooms(this.rooms) });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(frame);
      } catch {
        /* socket already closed */
      }
    }
  }

  /** Saves the list and keeps the prune alarm only while there are entries to prune. */
  private async persist(): Promise<void> {
    if (this.rooms.size === 0) {
      await this.ctx.storage.delete(STORAGE_KEY);
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.put(STORAGE_KEY, this.rooms);
    const at = nextPruneAt(this.rooms);
    if (at !== null) await this.ctx.storage.setAlarm(at);
  }
}
