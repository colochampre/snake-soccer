/**
 * Pure lobby logic: the public room list kept by the Lobby Durable Object. Immutable
 * functions over a Map so they can be unit tested without any Workers API.
 */
import type { LobbySummary } from '../../../shared/protocol';
import { ALLOWED_DURATIONS, ALLOWED_MODES, BALL_PATTERN, COUNTRY_PATTERN, ROOM_ID_PATTERN } from '../room/config';

/** A room that has not reported for this long is assumed gone (its heartbeat is 5 min). */
export const LOBBY_STALE_MS = 10 * 60 * 1000;

export interface LobbyEntry {
  summary: LobbySummary;
  /** When the room last reported. Drives pruning. */
  updatedAt: number;
}

export type LobbyState = ReadonlyMap<string, LobbyEntry>;

/** Upper bound for player counts: well above any mode's capacity, but not arbitrary numbers. */
const MAX_COUNT = 100;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT;
}

/**
 * Validates an upsert body. Private rooms are refused here too, so a bug in the reporter
 * can never leak one into the public list.
 */
export function parseSummary(raw: unknown): LobbySummary | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.private === true) return null;
  if (typeof r.id !== 'string' || !ROOM_ID_PATTERN.test(r.id)) return null;
  if (typeof r.mode !== 'string' || !(ALLOWED_MODES as readonly string[]).includes(r.mode)) return null;
  if (typeof r.duration !== 'number' || !ALLOWED_DURATIONS.includes(r.duration)) return null;
  if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null;
  if (typeof r.ball !== 'string' || !BALL_PATTERN.test(r.ball)) return null;
  if (r.hostCountry !== null && (typeof r.hostCountry !== 'string' || !COUNTRY_PATTERN.test(r.hostCountry))) return null;
  if (!isCount(r.playerCount)) return null;
  if (r.maxPlayers !== null && !isCount(r.maxPlayers)) return null;
  return {
    id: r.id,
    mode: r.mode as LobbySummary['mode'],
    duration: r.duration,
    ball: r.ball,
    hostCountry: r.hostCountry as string | null,
    playerCount: r.playerCount,
    maxPlayers: r.maxPlayers as number | null,
    createdAt: r.createdAt,
  };
}

export function sameSummary(a: LobbySummary, b: LobbySummary): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function upsertRoom(state: LobbyState, summary: LobbySummary, now: number): LobbyState {
  return new Map(state).set(summary.id, { summary, updatedAt: now });
}

export function removeRoom(state: LobbyState, id: string): LobbyState {
  if (!state.has(id)) return state;
  const next = new Map(state);
  next.delete(id);
  return next;
}

/** Drops entries not refreshed within LOBBY_STALE_MS. Returns the same state when nothing is stale. */
export function pruneStale(state: LobbyState, now: number): LobbyState {
  const kept = [...state].filter(([, e]) => now - e.updatedAt < LOBBY_STALE_MS);
  return kept.length === state.size ? state : new Map(kept);
}

/** When the next entry goes stale, or null when the lobby is empty (no alarm needed). */
export function nextPruneAt(state: LobbyState): number | null {
  let earliest: number | null = null;
  for (const { updatedAt } of state.values()) {
    if (earliest === null || updatedAt < earliest) earliest = updatedAt;
  }
  return earliest === null ? null : earliest + LOBBY_STALE_MS;
}

/** The list clients receive: oldest room first, the order the old Map-based server produced. */
export function listRooms(state: LobbyState): LobbySummary[] {
  return [...state.values()]
    .map((e) => e.summary)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
