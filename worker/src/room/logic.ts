/**
 * Pure room logic. Every function takes the room state plus the sender's id and returns the
 * new state and a list of effects. The Durable Object only persists the state and delivers
 * the effects, so the rules can be unit tested without any Workers API.
 *
 * Ported from server/roomSocket.js: event names and payload shapes are unchanged.
 */
import type {
  ClientEvent,
  LobbySummary,
  P2PRoomConfig,
  Player,
  RoomView,
  ServerMessage,
  TeamId,
  TeamNames,
} from '../../../shared/protocol';
import type { RoomConfig } from './config';
import {
  HOST_LEFT_MESSAGE,
  MAX_PRACTICE_PLAYERS,
  ROOM_FULL_MESSAGE,
  NICKNAME_RULES_MESSAGE,
  NICKNAME_TAKEN_MESSAGE,
  ROOM_NOT_FOUND_MESSAGE,
  assignTeam,
  canStartGame,
  generateVibrantColor,
  getMaxPlayers,
  getPlayersPerTeam,
  getTeamColor,
  normalizeNickname,
} from './rules';

export interface RoomState extends RoomConfig {
  id: string;
  createdAt: number;
  players: Player[];
  teamNames: TeamNames;
  p2pGameActive: boolean;
  p2pHostId: string | null;
  /** True once somebody joined. A room nobody ever joins expires sooner. */
  everJoined: boolean;
  /** When the last player left, or null while somebody is in. Drives the TTL alarm. */
  emptySince: number | null;
  /** When a practice match should auto-start, or null. Persisted so eviction cannot lose it. */
  practiceStartAt: number | null;
}

/**
 * Who receives an effect. 'all' and 'others' resolve against `Result.audience` (the
 * members that should get broadcasts); `others` excludes the sender.
 */
export type Target = 'self' | 'all' | 'others' | { id: string };

export type Effect = { to: Target } & ServerMessage;

export interface Result {
  /** New state, or null when the room was closed and must be deleted. */
  state: RoomState | null;
  effects: Effect[];
  /** Member ids for 'all' / 'others'. */
  audience: string[];
}

export interface Deps {
  now: number;
  random: () => number;
  /** Is there an open socket for this player id? */
  isConnected: (playerId: string) => boolean;
}

export const PRACTICE_START_DELAY_MS = 1000;

export function createRoomState(id: string, config: RoomConfig, now: number): RoomState {
  return {
    ...config,
    id,
    createdAt: now,
    players: [],
    teamNames: { team1: 'Equipo A', team2: 'Equipo B' },
    p2pGameActive: false,
    p2pHostId: null,
    everJoined: false,
    emptySince: null,
    practiceStartAt: null,
  };
}

/** The room as `room-joined` exposes it: no internal bookkeeping. */
export function roomView(s: RoomState): RoomView {
  return {
    id: s.id,
    private: s.private,
    duration: s.duration,
    mode: s.mode,
    ball: s.ball,
    hostCountry: s.hostCountry,
    createdAt: s.createdAt,
    players: s.players,
    teamNames: s.teamNames,
    p2pGameActive: s.p2pGameActive,
    p2pHostId: s.p2pHostId,
  };
}

/** What the public lobby shows. Null for private rooms: they are never listed. */
export function toLobbySummary(s: RoomState): LobbySummary | null {
  if (s.private) return null;
  return {
    id: s.id,
    mode: s.mode,
    duration: s.duration,
    ball: s.ball,
    hostCountry: s.hostCountry,
    playerCount: s.players.length,
    maxPlayers: getMaxPlayers(s.mode),
    createdAt: s.createdAt,
  };
}

// --- lifetime ---------------------------------------------------------------

/** An empty room survives this long, so a page refresh does not lose it. */
export const EMPTY_ROOM_TTL_MS = 2 * 60 * 1000;
/** A room nobody ever joined (e.g. an abandoned create form) expires after this. */
export const NEVER_JOINED_TTL_MS = 10 * 60 * 1000;

/** When the room should be deleted, or null while somebody is in it. */
export function expiresAt(s: RoomState): number | null {
  if (s.players.length > 0) return null;
  if (s.emptySince !== null) return s.emptySince + EMPTY_ROOM_TTL_MS;
  return s.everJoined ? s.createdAt + EMPTY_ROOM_TTL_MS : s.createdAt + NEVER_JOINED_TTL_MS;
}

/** While somebody is in, wake up this often to drop players whose socket is gone. */
export const SAFETY_ALARM_MS = 5 * 60 * 1000;

/** The earliest moment the adapter must wake the room: expiry, practice start or safety check. */
export function nextWakeAt(s: RoomState, now: number): number {
  const candidates: number[] = [];
  const expiry = expiresAt(s);
  if (expiry !== null) candidates.push(expiry);
  if (s.practiceStartAt !== null) candidates.push(s.practiceStartAt);
  if (s.players.length > 0) candidates.push(now + SAFETY_ALARM_MS);
  return Math.min(...candidates);
}

/** Players listed in the room whose socket is no longer open (not in `openIds`). */
export function ghostIds(s: RoomState | null, openIds: ReadonlySet<string>): string[] {
  return s ? s.players.filter((p) => !openIds.has(p.id)).map((p) => p.id) : [];
}

// --- helpers ----------------------------------------------------------------

const ids = (players: Player[]): string[] => players.map((p) => p.id);

function asRecord(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

function unchanged(s: RoomState | null, effects: Effect[] = []): Result {
  return { state: s, effects, audience: s ? ids(s.players) : [] };
}

function done(s: RoomState, effects: Effect[]): Result {
  return { state: s, effects, audience: ids(s.players) };
}

function roomConfigOf(s: RoomState): P2PRoomConfig {
  return { duration: s.duration, mode: s.mode, teamNames: s.teamNames };
}

function lobbyUpdated(s: RoomState, to: Target = 'all'): Effect {
  return {
    to,
    event: 'lobby-updated',
    data: { players: s.players, canStart: canStartGame(s.mode, s.players), teamNames: s.teamNames },
  };
}

function joinActiveGame(s: RoomState): Effect {
  return {
    to: 'self',
    event: 'p2p-join-active-game',
    data: { hostId: s.players[0]?.id, players: s.players, roomConfig: roomConfigOf(s) },
  };
}

/** Marks the match as running and tells everybody to start. Mutates `s` (already a copy). */
function startMatch(s: RoomState): Effect[] {
  const hostId = s.players[0]?.id;
  if (!hostId) return [];
  s.p2pGameActive = true;
  s.practiceStartAt = null;
  s.p2pHostId = hostId; // Track the original host
  return [
    {
      to: 'all',
      event: 'p2p-start-game',
      data: { hostId, players: s.players, roomConfig: roomConfigOf(s) },
    },
  ];
}

// --- event handlers ---------------------------------------------------------

function join(prev: RoomState, sender: string, data: unknown, deps: Deps): Result {
  const nickname = normalizeNickname(asRecord(data).username);
  if (!nickname) {
    return unchanged(prev, [
      { to: 'self', event: 'error', data: { code: 'invalid-nickname', message: NICKNAME_RULES_MESSAGE } },
    ]);
  }

  const s = structuredClone(prev);
  const takenKey = nickname.toLowerCase();

  // One entry per connection: a second join-room from the same socket with another
  // name must not leave a duplicate player behind.
  const sameSocketIndex = s.players.findIndex(
    (p) => p.id === sender && p.username.toLowerCase() !== takenKey,
  );
  if (sameSocketIndex !== -1) s.players.splice(sameSocketIndex, 1);

  // A replaced entry keeps its position so players[0] (the host) survives a refresh.
  const existingIndex = s.players.findIndex((p) => p.username.toLowerCase() === takenKey);
  const existing = existingIndex === -1 ? undefined : s.players[existingIndex];
  // A name is only reusable by the same socket or by a stale entry whose socket is
  // gone (page refresh before the close event).
  if (existing && existing.id !== sender && deps.isConnected(existing.id)) {
    return unchanged(prev, [
      { to: 'self', event: 'error', data: { code: 'nickname-taken', message: NICKNAME_TAKEN_MESSAGE } },
    ]);
  }
  if (existing && existing.id !== sender && prev.p2pGameActive && existing.id === prev.p2pHostId) {
    // The WebRTC host died with its old page: same outcome as the host leaving mid-match.
    // The joining socket is not a member yet, so it is added to the audience explicitly.
    return closeRoomHostLeft([...ids(s.players.filter((p) => p !== existing)), sender]);
  }
  if (existing) s.players.splice(existingIndex, 1);
  const insertAt = existing ? existingIndex : sameSocketIndex !== -1 ? sameSocketIndex : s.players.length;
  // Capacity is checked after the same-socket and stale same-nickname entries are gone,
  // so a returning player reclaims their own slot instead of counting as new.
  if (s.players.length >= (getMaxPlayers(s.mode) ?? MAX_PRACTICE_PLAYERS)) {
    return unchanged(prev, [
      { to: 'self', event: 'error', data: { code: 'room-full', message: ROOM_FULL_MESSAGE } },
    ]);
  }

  const team = existing ? existing.team : assignTeam(s.mode, s.players);
  const player: Player = {
    id: sender,
    username: nickname,
    team,
    color: s.mode === 'practica' ? generateVibrantColor(deps.random) : getTeamColor(team),
    isReady: s.mode === 'practica',
    role: existing ? existing.role : 'player',
  };
  s.players.splice(insertAt, 0, player);
  s.everJoined = true;
  s.emptySince = null;

  const canStart = canStartGame(s.mode, s.players);
  const effects: Effect[] = [
    {
      to: 'self',
      event: 'room-joined',
      data: {
        player,
        players: s.players,
        room: roomView(s),
        canStart,
        p2pGameActive: s.p2pGameActive,
        hostId: s.players[0]?.id,
      },
    },
    lobbyUpdated(s, 'others'),
  ];

  // TODO(stage 3): report the new player count to the Lobby Durable Object here.
  if (s.p2pGameActive) {
    // A match is already running: the newcomer joins it
    effects.push(joinActiveGame(s));
    return done(s, effects);
  }
  if (!canStart) return done(s, effects);

  if (s.mode === 'practica') {
    s.practiceStartAt ??= deps.now + PRACTICE_START_DELAY_MS;
    return done(s, effects);
  }
  effects.push(...startMatch(s));
  return done(s, effects);
}

/** Fires after the practice delay; does nothing if the room changed in the meantime. */
export function startPracticeMatch(prev: RoomState | null): Result {
  if (!prev || prev.practiceStartAt === null) return unchanged(prev);
  const s = structuredClone(prev);
  s.practiceStartAt = null;
  if (s.p2pGameActive || s.players.length === 0) return done(s, []);
  return done(s, startMatch(s));
}

function switchTeam(prev: RoomState, sender: string): Result {
  if (prev.mode === 'practica') return unchanged(prev);
  const me = prev.players.find((p) => p.id === sender);
  if (!me || me.isReady) return unchanged(prev);

  const targetTeam: TeamId = me.team === 'team1' ? 'team2' : 'team1';
  const targetCount = prev.players.filter((p) => p.team === targetTeam).length;
  if (targetCount >= getPlayersPerTeam(prev.mode)) return unchanged(prev);

  const s = structuredClone(prev);
  const player = s.players.find((p) => p.id === sender) as Player;
  player.team = targetTeam;
  player.color = getTeamColor(targetTeam);
  return done(s, [lobbyUpdated(s)]);
}

function playerReady(prev: RoomState, sender: string): Result {
  const isMember = prev.players.some((p) => p.id === sender);
  if (!isMember) return unchanged(prev);

  // A match is running: no ready toggle, the player just joins it
  if (prev.p2pGameActive) return unchanged(prev, [joinActiveGame(prev)]);

  const s = structuredClone(prev);
  const player = s.players.find((p) => p.id === sender) as Player;
  player.isReady = !player.isReady;

  const effects: Effect[] = [lobbyUpdated(s)];
  if (canStartGame(s.mode, s.players)) effects.push(...startMatch(s));
  return done(s, effects);
}

/**
 * Host gone mid-match: close the room and kick everybody. The members still need to be
 * told, so the audience is captured before the room is dropped.
 */
function closeRoomHostLeft(audience: string[]): Result {
  return {
    state: null,
    effects: [{ to: 'all', event: 'p2p-room-closed', data: { reason: HOST_LEFT_MESSAGE } }],
    audience,
  };
}

/**
 * The single cleanup path. `leave-room` (explicit) and a socket close (disconnect) differ
 * only in who gets told: a disconnect also warns peers so they tear down WebRTC.
 */
export function removeMember(
  prev: RoomState | null,
  sender: string,
  kind: 'leave' | 'disconnect',
  deps: Deps,
): Result {
  if (!prev) return unchanged(prev);
  const index = prev.players.findIndex((p) => p.id === sender);
  if (index === -1) return unchanged(prev);

  const s = structuredClone(prev);
  s.players.splice(index, 1);
  const effects: Effect[] = [];

  if (s.p2pGameActive) {
    if (sender === s.p2pHostId) {
      return closeRoomHostLeft(ids(s.players));
    }
    // A client left: the host removes their snake
    effects.push({ to: 'all', event: 'p2p-player-left', data: { playerId: sender } });
  }

  if (kind === 'disconnect') {
    effects.push({ to: 'all', event: 'peer-disconnected', data: { peerId: sender } });
  }
  effects.push(lobbyUpdated(s));

  if (s.players.length === 0) s.emptySince = deps.now;
  // TODO(stage 3): report the new player count to the Lobby Durable Object here.
  return done(s, effects);
}

function setTeamName(prev: RoomState, sender: string, data: unknown): Result {
  const d = asRecord(data);
  const team = d.team;
  if (team !== 'team1' && team !== 'team2') return unchanged(prev);

  // Only the team leader (first player of the team) can rename it
  const leader = prev.players.find((p) => p.team === team);
  if (!leader || leader.id !== sender) return unchanged(prev);

  if (typeof d.name !== 'string') return unchanged(prev);
  const cleanName = d.name.trim().slice(0, 20);
  if (!cleanName) return unchanged(prev);

  const s = structuredClone(prev);
  s.teamNames[team] = cleanName;
  return done(s, [lobbyUpdated(s)]);
}

function isMember(s: RoomState, id: unknown): id is string {
  return typeof id === 'string' && s.players.some((p) => p.id === id);
}

/** Signaling is only relayed between two members of this room. */
function relay(
  s: RoomState,
  sender: string,
  data: unknown,
  event: 'rtc-offer' | 'rtc-answer' | 'rtc-ice-candidate',
): Result {
  const d = asRecord(data);
  if (!isMember(s, sender) || !isMember(s, d.targetId)) return unchanged(s);
  const to = { id: d.targetId };
  switch (event) {
    case 'rtc-offer':
      return unchanged(s, [{ to, event, data: { fromId: sender, offer: d.offer } }]);
    case 'rtc-answer':
      return unchanged(s, [{ to, event, data: { fromId: sender, answer: d.answer } }]);
    case 'rtc-ice-candidate':
      return unchanged(s, [{ to, event, data: { fromId: sender, candidate: d.candidate } }]);
  }
}

function rtcRequestConnection(s: RoomState, sender: string, data: unknown): Result {
  const hostId = asRecord(data).hostId;
  const requester = s.players.find((p) => p.id === sender);
  // Never trust a client-sent name: use the one validated in join-room
  if (!requester || !isMember(s, hostId)) return unchanged(s);
  return unchanged(s, [
    { to: { id: hostId }, event: 'rtc-request-connection', data: { peerId: sender, username: requester.username } },
  ]);
}

// P2P game over: the host already showed the summary to every peer, the server only
// needs to release the room.
function p2pGameOver(prev: RoomState, sender: string): Result {
  if (!isMember(prev, sender)) return unchanged(prev);
  const s = structuredClone(prev);
  s.p2pGameActive = false;
  s.p2pHostId = null;
  return done(s, []);
}

/** Routes one validated client event. `state` is null when the room does not exist. */
export function dispatch(
  state: RoomState | null,
  sender: string,
  event: ClientEvent,
  data: unknown,
  deps: Deps,
): Result {
  if (!state) {
    if (event !== 'join-room') return unchanged(null);
    return unchanged(null, [
      { to: 'self', event: 'error', data: { message: ROOM_NOT_FOUND_MESSAGE, redirect: true } },
    ]);
  }
  switch (event) {
    case 'join-room':
      return join(state, sender, data, deps);
    case 'switch-team':
      return switchTeam(state, sender);
    case 'player-ready':
      return playerReady(state, sender);
    case 'leave-room':
      return removeMember(state, sender, 'leave', deps);
    case 'set-team-name':
      return setTeamName(state, sender, data);
    case 'rtc-request-connection':
      return rtcRequestConnection(state, sender, data);
    case 'rtc-offer':
    case 'rtc-answer':
    case 'rtc-ice-candidate':
      return relay(state, sender, data, event);
    case 'p2p-game-over':
      return p2pGameOver(state, sender);
  }
}
