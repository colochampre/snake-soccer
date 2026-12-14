import { describe, expect, it } from 'vitest';
import type { LobbySummary } from '../shared/protocol';
import {
  LOBBY_STALE_MS,
  listRooms,
  nextPruneAt,
  parseSummary,
  pruneStale,
  removeRoom,
  sameSummary,
  upsertRoom,
  type LobbyState,
} from '../worker/src/lobby/logic';
import { createRoomState, toLobbySummary } from '../worker/src/room/logic';

const NOW = 1_000_000;

function summary(id: string, createdAt: number, playerCount = 0): LobbySummary {
  return { id, mode: '1vs1', duration: 120, ball: 'texture-1', hostCountry: 'ar', playerCount, maxPlayers: 2, createdAt };
}

const empty: LobbyState = new Map();

describe('toLobbySummary', () => {
  const config = { private: false, duration: 300, mode: '2vs2' as const, ball: 'texture-3', hostCountry: 'ar' };

  it('exposes only the public fields, with the player count and capacity', () => {
    const state = createRoomState('abc123', config, NOW);
    expect(toLobbySummary(state)).toEqual({
      id: 'abc123', mode: '2vs2', duration: 300, ball: 'texture-3', hostCountry: 'ar',
      playerCount: 0, maxPlayers: 4, createdAt: NOW,
    });
  });

  it('is null for private rooms', () => {
    expect(toLobbySummary(createRoomState('abc123', { ...config, private: true }, NOW))).toBeNull();
  });

  it('has no capacity in practice mode', () => {
    const state = createRoomState('abc123', { ...config, mode: 'practica' }, NOW);
    expect(toLobbySummary(state)?.maxPlayers).toBeNull();
  });
});

describe('lobby state', () => {
  it('upsert adds and replaces without mutating the previous state', () => {
    const a = upsertRoom(empty, summary('aaaaaa', 1), NOW);
    const b = upsertRoom(a, summary('aaaaaa', 1, 1), NOW + 5);
    expect(empty.size).toBe(0);
    expect(a.get('aaaaaa')?.summary.playerCount).toBe(0);
    expect(b.get('aaaaaa')).toEqual({ summary: summary('aaaaaa', 1, 1), updatedAt: NOW + 5 });
    expect(b.size).toBe(1);
  });

  it('remove drops the room and returns the same state when it is unknown', () => {
    const a = upsertRoom(empty, summary('aaaaaa', 1), NOW);
    expect(removeRoom(a, 'aaaaaa').size).toBe(0);
    expect(removeRoom(a, 'bbbbbb')).toBe(a);
  });

  it('lists oldest first, like the old Map-based server', () => {
    let s = upsertRoom(empty, summary('cccccc', 30), NOW);
    s = upsertRoom(s, summary('aaaaaa', 10), NOW);
    s = upsertRoom(s, summary('bbbbbb', 20), NOW);
    expect(listRooms(s).map((r) => r.id)).toEqual(['aaaaaa', 'bbbbbb', 'cccccc']);
  });

  it('sameSummary detects a changed player count', () => {
    expect(sameSummary(summary('aaaaaa', 1), summary('aaaaaa', 1))).toBe(true);
    expect(sameSummary(summary('aaaaaa', 1), summary('aaaaaa', 1, 1))).toBe(false);
  });
});

describe('pruning', () => {
  it('drops only entries older than the stale limit', () => {
    let s = upsertRoom(empty, summary('aaaaaa', 1), NOW);
    s = upsertRoom(s, summary('bbbbbb', 2), NOW + 60_000);
    const pruned = pruneStale(s, NOW + LOBBY_STALE_MS);
    expect([...pruned.keys()]).toEqual(['bbbbbb']);
  });

  it('keeps the same state when nothing is stale', () => {
    const s = upsertRoom(empty, summary('aaaaaa', 1), NOW);
    expect(pruneStale(s, NOW + LOBBY_STALE_MS - 1)).toBe(s);
  });

  it('a heartbeat (upsert) postpones the prune', () => {
    let s = upsertRoom(empty, summary('aaaaaa', 1), NOW);
    s = upsertRoom(s, summary('aaaaaa', 1), NOW + LOBBY_STALE_MS - 1);
    expect(pruneStale(s, NOW + LOBBY_STALE_MS).size).toBe(1);
  });

  it('nextPruneAt is the oldest entry deadline, or null when empty (no alarm)', () => {
    expect(nextPruneAt(empty)).toBeNull();
    let s = upsertRoom(empty, summary('aaaaaa', 1), NOW + 10);
    s = upsertRoom(s, summary('bbbbbb', 2), NOW + 99);
    expect(nextPruneAt(s)).toBe(NOW + 10 + LOBBY_STALE_MS);
  });
});

describe('parseSummary', () => {
  it('accepts a valid summary', () => {
    expect(parseSummary(summary('aaaaaa', 1))).toEqual(summary('aaaaaa', 1));
  });

  it('refuses private rooms as a second guard', () => {
    expect(parseSummary({ ...summary('aaaaaa', 1), private: true })).toBeNull();
  });

  it('refuses malformed bodies', () => {
    expect(parseSummary(null)).toBeNull();
    expect(parseSummary('x')).toBeNull();
    expect(parseSummary({ ...summary('aaaaaa', 1), id: '__proto__' })).toBeNull();
    expect(parseSummary({ ...summary('aaaaaa', 1), mode: '9vs9' })).toBeNull();
    expect(parseSummary({ ...summary('aaaaaa', 1), playerCount: '1' })).toBeNull();
  });

  it('refuses each field outside the room-creation whitelist', () => {
    const base = summary('aaaaaa', 1);
    const bad: Record<string, unknown>[] = [
      { id: 'AAAAAA' }, { id: 'aaaaa' },
      { mode: 'x' },
      { duration: 90 }, { duration: '120' },
      { ball: 'texture-123' }, { ball: '<img>' }, { ball: 5 },
      { hostCountry: 'ARG' }, { hostCountry: 'A1' }, { hostCountry: 7 },
      { playerCount: 1.5 }, { playerCount: -1 }, { playerCount: 1e9 }, { playerCount: NaN },
      { maxPlayers: 2.5 }, { maxPlayers: 1e9 }, { maxPlayers: '2' },
      { createdAt: 'now' }, { createdAt: Infinity },
    ];
    for (const patch of bad) expect(parseSummary({ ...base, ...patch }), JSON.stringify(patch)).toBeNull();
  });

  it('accepts practice mode (no capacity) and no host country', () => {
    const s = { ...summary('aaaaaa', 1), mode: 'practica' as const, maxPlayers: null, hostCountry: null };
    expect(parseSummary(s)).toEqual(s);
  });

  it('does not copy extra fields into the list', () => {
    const parsed = parseSummary({ ...summary('aaaaaa', 1), players: ['secret'] });
    expect(parsed).toEqual(summary('aaaaaa', 1));
  });
});
