/**
 * One Durable Object per match lobby. A thin adapter: the rules live in ./logic.ts (pure),
 * this class owns sockets, persistence, rate limiting and the TTL alarm.
 *
 * Uses the Hibernation API, so the object may be evicted with sockets open. Anything that
 * must survive lives in storage (the room state) or in the socket attachment (playerId).
 */
import {
  CLIENT_EVENTS,
  CLOSE_CODE,
  MAX_MESSAGE_BYTES,
  MAX_SOCKETS_PER_ROOM,
  PROTOCOL_VERSION,
  RATE_LIMIT,
  type ClientEvent,
  type ServerMessage,
} from '../../../shared/protocol';
import type { Env } from '../env';
import { lobbyStub } from '../lobby/stub';
import { encode, refuseProtocolMismatch, refuseSocket, utf8Bytes } from '../ws';
import type { RoomConfig } from './config';
import {
  createRoomState,
  dispatch,
  expiresAt,
  ghostIds,
  nextWakeAt,
  removeMember,
  SAFETY_ALARM_MS,
  startPracticeMatch,
  toLobbySummary,
  type Deps,
  type Effect,
  type Result,
  type RoomState,
} from './logic';
import { ROOM_NOT_FOUND_MESSAGE, getMaxPlayers } from './rules';
interface Attachment {
  playerId: string;
}

const STORAGE_KEY = 'room';
/** Waits before the 2nd and 3rd attempt of a failed lobby call. */
const LOBBY_RETRY_DELAYS_MS = [250, 1000];

export class RoomDO implements DurableObject {
  private room: RoomState | null = null;
  /** Message timestamps per player. In memory only: a reset after hibernation is harmless. */
  private recent = new Map<string, number[]>();
  /** Player count last sent to the lobby (null: nothing sent yet, or the last send failed). */
  private reportedCount: number | null = null;
  /** Lobby calls run one after another, so a late upsert can never undo a remove. */
  private lobbyQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
  ) {
    // Memory is lost on hibernation: reload the room before serving anything.
    void this.ctx.blockConcurrencyWhile(async () => {
      this.room = (await this.ctx.storage.get<RoomState>(STORAGE_KEY)) ?? null;
      await this.reconcile();
    });
  }

  // --- HTTP ---------------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);

    if (pathname === '/init' && request.method === 'POST') return this.init(request);
    if (pathname === '/info' && request.method === 'GET') return this.info();
    if (pathname.startsWith('/ws/')) return this.upgrade(request, searchParams);
    return new Response('Not found', { status: 404 });
  }

  private async init(request: Request): Promise<Response> {
    if (this.room !== null) return new Response('Room already exists', { status: 409 });
    const body = (await request.json()) as { id: string; config: RoomConfig };
    this.room = createRoomState(body.id, body.config, Date.now());
    await this.persist();
    return new Response(null, { status: 201 });
  }

  private info(): Response {
    const room = this.room;
    if (room === null) return Response.json({ exists: false });
    return Response.json({
      exists: true,
      playerCount: room.players.length,
      maxPlayers: getMaxPlayers(room.mode),
      mode: room.mode,
    });
  }

  private upgrade(request: Request, params: URLSearchParams): Response {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    if (params.get('v') !== String(PROTOCOL_VERSION)) {
      return refuseProtocolMismatch();
    }
    if (this.room === null) {
      return refuseSocket(
        { event: 'error', data: { message: ROOM_NOT_FOUND_MESSAGE, redirect: true } },
        CLOSE_CODE.ROOM_GONE,
      );
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS_PER_ROOM) {
      return refuseSocket(
        { event: 'error', data: { code: 'room-busy', message: 'Demasiadas conexiones en esta sala.' } },
        CLOSE_CODE.ROOM_BUSY,
      );
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    // The id is generated here, never taken from the client
    const playerId = crypto.randomUUID();
    server.serializeAttachment({ playerId } satisfies Attachment);
    server.send(encode({ event: 'welcome', data: { playerId } }));
    return new Response(null, { status: 101, webSocket: client });
  }

  // --- WebSocket (Hibernation API) -------------------------------------------

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string') return ws.close(CLOSE_CODE.UNSUPPORTED, 'Text frames only');
    // Cheap pre-check: UTF-8 bytes are never fewer than UTF-16 code units
    if (raw.length > MAX_MESSAGE_BYTES || utf8Bytes(raw) > MAX_MESSAGE_BYTES) {
      return ws.close(CLOSE_CODE.TOO_BIG, 'Message too large');
    }

    const playerId = this.playerIdOf(ws);
    if (playerId === null) return ws.close(CLOSE_CODE.RATE_LIMITED, 'No session');
    if (this.rateLimited(playerId)) return ws.close(CLOSE_CODE.RATE_LIMITED, 'Too many messages');

    let envelope: unknown;
    try {
      envelope = JSON.parse(raw);
    } catch {
      return this.reply(ws, { code: 'bad-message', message: 'Mensaje inválido' });
    }
    const event = typeof envelope === 'object' && envelope !== null
      ? (envelope as { event?: unknown }).event
      : undefined;
    if (typeof event !== 'string' || !(CLIENT_EVENTS as readonly string[]).includes(event)) {
      return this.reply(ws, { code: 'unknown-event', message: 'Evento desconocido' });
    }

    const data = (envelope as { data?: unknown }).data;
    const result = dispatch(this.room, playerId, event as ClientEvent, data, this.deps());
    await this.commit(result, playerId);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.cleanup(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.cleanup(ws);
  }

  /** Close and error share one path; the pure `removeMember` is also what leave-room uses. */
  private async cleanup(ws: WebSocket): Promise<void> {
    const playerId = this.playerIdOf(ws);
    if (playerId === null) return;
    this.recent.delete(playerId);
    const result = removeMember(this.room, playerId, 'disconnect', this.deps());
    await this.commit(result, playerId);
  }

  // --- Alarm: one alarm, always the earliest deadline (see nextWakeAt) -------

  async alarm(): Promise<void> {
    await this.reconcile();
    if (this.room !== null && this.room.practiceStartAt !== null && this.room.practiceStartAt <= Date.now()) {
      await this.commit(startPracticeMatch(this.room), '');
    }
    if (this.room === null) return;
    const at = expiresAt(this.room);
    if (at !== null && at <= Date.now()) {
      await this.destroyRoom(this.room);
      return;
    }
    // Heartbeat: keeps the lobby entry from being pruned while the room is alive. Also
    // recovers a lost first report, even for a room nobody has joined (see scheduleAlarm).
    this.reportToLobby(this.room, true);
    await this.scheduleAlarm();
  }

  /**
   * Players whose socket is gone (missed close event, eviction) are removed through the
   * same path as a disconnect. Idempotent: a later webSocketClose finds nobody to remove.
   */
  private async reconcile(): Promise<void> {
    const open = new Set(this.sockets().map(([, id]) => id));
    for (const id of ghostIds(this.room, open)) {
      this.recent.delete(id);
      await this.commit(removeMember(this.room, id, 'disconnect', this.deps()), id);
    }
  }

  // --- Internals -----------------------------------------------------------

  private deps(): Deps {
    const live = new Set(this.sockets().map(([, id]) => id));
    return { now: Date.now(), random: Math.random, isConnected: (id) => live.has(id) };
  }

  /** Open sockets paired with their player id. */
  private sockets(): [WebSocket, string][] {
    const out: [WebSocket, string][] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const id = this.playerIdOf(ws);
      if (id !== null) out.push([ws, id]);
    }
    return out;
  }

  private playerIdOf(ws: WebSocket): string | null {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    return attachment?.playerId ?? null;
  }

  private reply(ws: WebSocket, error: { code?: string; message: string }): void {
    ws.send(encode({ event: 'error', data: error }));
  }

  private rateLimited(playerId: string): boolean {
    const now = Date.now();
    const marks = (this.recent.get(playerId) ?? []).filter((t) => now - t < RATE_LIMIT.windowMs);
    marks.push(now);
    this.recent.set(playerId, marks);
    return marks.length > RATE_LIMIT.messages;
  }

  /** Applies a logic result: deliver effects, then persist (or delete) the room. */
  private async commit(result: Result, senderId: string): Promise<void> {
    this.deliver(result, senderId);
    const previous = this.room;
    this.room = result.state;

    if (result.state === null) {
      if (previous !== null) await this.destroyRoom(previous);
      return;
    }
    if (result.state !== previous) await this.persist();
  }

  private deliver(result: Result, senderId: string): void {
    const byId = new Map(this.sockets().map(([ws, id]) => [id, ws]));
    for (const effect of result.effects) {
      const { to, ...message } = effect satisfies Effect;
      const recipients =
        to === 'self' ? [senderId]
        : to === 'all' ? result.audience
        : to === 'others' ? result.audience.filter((id) => id !== senderId)
        : [to.id];
      const frame = encode(message as ServerMessage);
      for (const id of recipients) {
        try {
          byId.get(id)?.send(frame);
        } catch {
          /* socket already closed: cleanup arrives through webSocketClose */
        }
      }
    }
  }

  private async persist(): Promise<void> {
    if (this.room === null) return;
    await this.ctx.storage.put(STORAGE_KEY, this.room);
    await this.scheduleAlarm();
    this.reportToLobby(this.room);
  }

  private async scheduleAlarm(): Promise<void> {
    if (this.room === null) await this.ctx.storage.deleteAlarm();
    else {
      const now = Date.now();
      const wake = nextWakeAt(this.room, now);
      // A public room also wakes for the lobby heartbeat, even while empty
      await this.ctx.storage.setAlarm(this.room.private ? wake : Math.min(wake, now + SAFETY_ALARM_MS));
    }
  }

  /** Drops the room: remaining sockets are told to go away, storage and alarm are wiped. */
  private async destroyRoom(gone: RoomState): Promise<void> {
    this.room = null;
    if (!gone.private) this.callLobby('/remove', { id: gone.id });
    for (const [ws] of this.sockets()) {
      try {
        ws.close(CLOSE_CODE.ROOM_GONE, 'Room closed');
      } catch {
        /* already closed */
      }
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /**
   * Tells the lobby about this public room. Skipped when the player count is unchanged,
   * unless forced (the heartbeat). Never blocks or breaks the room: failures are logged.
   */
  private reportToLobby(room: RoomState, force = false): void {
    const summary = toLobbySummary(room);
    if (summary === null) return;
    if (!force && this.reportedCount === summary.playerCount) return;
    this.reportedCount = summary.playerCount;
    this.callLobby('/upsert', summary);
  }

  private callLobby(path: '/upsert' | '/remove', body: unknown): void {
    const task = this.lobbyQueue.then(async () => {
      // Retries stay inside the queued task, so the order of calls is preserved
      for (let attempt = 0; attempt < LOBBY_RETRY_DELAYS_MS.length + 1; attempt++) {
        try {
          const response = await lobbyStub(this.env).fetch(`https://lobby${path}`, {
            method: 'POST',
            body: JSON.stringify(body),
          });
          if (!response.ok) throw new Error(`lobby answered ${response.status}`);
          return;
        } catch (error) {
          console.error(`lobby ${path} failed (attempt ${attempt + 1}):`, error);
          const delay = LOBBY_RETRY_DELAYS_MS[attempt];
          if (delay === undefined) break;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
      this.reportedCount = null; // gave up: retry on the next change or heartbeat
    });
    this.lobbyQueue = task;
    this.ctx.waitUntil(task);
  }
}
