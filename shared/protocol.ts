/**
 * Wire protocol between the browser and the Room and Lobby Durable Objects.
 *
 * Every frame is a JSON text message shaped as `{ event, data? }`. The event names and
 * payloads are the ones the old socket.io server used, so the game client keeps working.
 *
 * KEEP IN SYNC: public/js/socketClient.js duplicates PROTOCOL_VERSION (the browser cannot
 * import TypeScript). A unit test fails if they drift apart.
 */

/** Bump on every incompatible change. Sent by the client as `?v=`. */
export const PROTOCOL_VERSION = 1;

/** WebRTC SDP offers can pass 4 KB, so the limit is generous. */
export const MAX_MESSAGE_BYTES = 16384;

/** Per connection. ICE candidates arrive in bursts (a 3vs3 host relays 5 peers), hence the large budget. */
/** Open WebSockets one room accepts. */
export const MAX_SOCKETS_PER_ROOM = 32;

/** Open WebSockets the lobby accepts. */
export const MAX_SOCKETS_PER_LOBBY = 500;

export const RATE_LIMIT = { messages: 300, windowMs: 10_000 } as const;

/** WebSocket close codes. 4xxx are application codes; the client never retries them. */
export const CLOSE_CODE = {
  /** Policy violation: rate limit exceeded or origin refused. */
  RATE_LIMITED: 1008,
  /** Message larger than MAX_MESSAGE_BYTES. */
  TOO_BIG: 1009,
  /** Unsupported data (binary frame). */
  UNSUPPORTED: 1003,
  /** Client and server speak different protocol versions. */
  PROTOCOL_MISMATCH: 4002,
  /** The room does not exist (or was closed). */
  ROOM_GONE: 4004,
  /** The room (or the lobby) already has its maximum number of connections. */
  ROOM_BUSY: 4005,
} as const;

// --- Shared domain types ----------------------------------------------------

export type RoomMode = '1vs1' | '2vs2' | '3vs3' | 'practica';
export type TeamId = 'team1' | 'team2';
export type PlayerRole = 'player' | 'spectator';

export interface TeamNames {
  team1: string;
  team2: string;
}

export interface Player {
  /** Server-generated per WebSocket. Replaces socket.id from the socket.io days. */
  id: string;
  username: string;
  team: TeamId | null;
  color: string;
  isReady: boolean;
  role: PlayerRole;
}

/** The room as clients see it (room-joined). */
export interface RoomView {
  id: string;
  private: boolean;
  duration: number;
  mode: RoomMode;
  ball: string;
  hostCountry: string | null;
  createdAt: number;
  players: Player[];
  teamNames: TeamNames;
  p2pGameActive: boolean;
  p2pHostId: string | null;
}

export interface P2PRoomConfig {
  duration: number;
  mode: RoomMode;
  teamNames: TeamNames;
}

/** A public room as the lobby lists it (rooms-updated). */
export interface LobbySummary {
  id: string;
  mode: RoomMode;
  duration: number;
  ball: string;
  hostCountry: string | null;
  playerCount: number;
  maxPlayers: number | null;
  createdAt: number;
}

// --- Client -> server -------------------------------------------------------

/** `roomId` is still sent by the client but ignored: a socket belongs to one room. */
export type ClientMessage =
  | { event: 'join-room'; data: { roomId?: string; username: string } }
  | { event: 'switch-team'; data?: { roomId?: string } }
  | { event: 'player-ready'; data?: { roomId?: string } }
  | { event: 'leave-room'; data?: string }
  | { event: 'set-team-name'; data: { roomId?: string; team: TeamId; name: string } }
  | { event: 'rtc-request-connection'; data: { roomId?: string; hostId: string } }
  | { event: 'rtc-offer'; data: { targetId: string; offer: unknown } }
  | { event: 'rtc-answer'; data: { targetId: string; answer: unknown } }
  | { event: 'rtc-ice-candidate'; data: { targetId: string; candidate: unknown } }
  | { event: 'p2p-game-over'; data?: { roomId?: string } };

export type ClientEvent = ClientMessage['event'];

export const CLIENT_EVENTS: readonly ClientEvent[] = [
  'join-room',
  'switch-team',
  'player-ready',
  'leave-room',
  'set-team-name',
  'rtc-request-connection',
  'rtc-offer',
  'rtc-answer',
  'rtc-ice-candidate',
  'p2p-game-over',
];

// --- Server -> client -------------------------------------------------------

export interface ErrorPayload {
  code?: string;
  message: string;
  redirect?: boolean;
}

export type ServerMessage =
  | { event: 'welcome'; data: { playerId: string } }
  | { event: 'error'; data: ErrorPayload }
  | { event: 'rooms-updated'; data: LobbySummary[] }
  | {
      event: 'room-joined';
      data: {
        player: Player;
        players: Player[];
        room: RoomView;
        canStart: boolean;
        p2pGameActive: boolean;
        hostId: string | undefined;
      };
    }
  | { event: 'lobby-updated'; data: { players: Player[]; canStart: boolean; teamNames: TeamNames } }
  | { event: 'p2p-start-game'; data: { hostId: string; players: Player[]; roomConfig: P2PRoomConfig } }
  | {
      event: 'p2p-join-active-game';
      data: { hostId: string | undefined; players: Player[]; roomConfig: P2PRoomConfig };
    }
  | { event: 'p2p-player-left'; data: { playerId: string } }
  | { event: 'p2p-room-closed'; data: { reason: string } }
  | { event: 'peer-disconnected'; data: { peerId: string } }
  | { event: 'rtc-request-connection'; data: { peerId: string; username: string } }
  | { event: 'rtc-offer'; data: { fromId: string; offer: unknown } }
  | { event: 'rtc-answer'; data: { fromId: string; answer: unknown } }
  | { event: 'rtc-ice-candidate'; data: { fromId: string; candidate: unknown } };

export type ServerEvent = ServerMessage['event'];
