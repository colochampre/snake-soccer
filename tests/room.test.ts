import { describe, expect, it } from 'vitest';
import type { ClientEvent } from '../shared/protocol';
import { parseRoomConfig } from '../worker/src/room/config';
import {
  createRoomState,
  dispatch,
  EMPTY_ROOM_TTL_MS,
  NEVER_JOINED_TTL_MS,
  expiresAt,
  ghostIds,
  nextWakeAt,
  SAFETY_ALARM_MS,
  removeMember,
  startPracticeMatch,
  type Effect,
  type Result,
  type RoomState,
} from '../worker/src/room/logic';
import { MAX_PRACTICE_PLAYERS, ROOM_FULL_MESSAGE, normalizeNickname, truncateUtf8 } from '../worker/src/room/rules';

const NOW = 1_000_000;

/** Small harness: holds the state and the set of "connected" socket ids. */
class Harness {
  state: RoomState | null;
  connected = new Set<string>();

  constructor(mode: '1vs1' | '2vs2' | '3vs3' | 'practica' = '1vs1') {
    const config = parseRoomConfig(formOf({ mode }));
    this.state = createRoomState('abc123', config, NOW);
  }

  private deps(now = NOW) {
    return { now, random: () => 0.5, isConnected: (id: string) => this.connected.has(id) };
  }

  send(sender: string, event: ClientEvent, data?: unknown, now = NOW): Result {
    this.connected.add(sender);
    const result = dispatch(this.state, sender, event, data, this.deps(now));
    this.state = result.state;
    return result;
  }

  join(sender: string, username: string): Result {
    return this.send(sender, 'join-room', { roomId: 'abc123', username });
  }

  drop(sender: string, kind: 'leave' | 'disconnect', now = NOW): Result {
    const result = removeMember(this.state, sender, kind, this.deps(now));
    this.connected.delete(sender);
    this.state = result.state;
    return result;
  }
}

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return form;
}

const events = (r: Result): string[] => r.effects.map((e) => e.event);
const find = (r: Result, event: string): Effect | undefined => r.effects.find((e) => e.event === event);

describe('nickname validation', () => {
  it('normalizes whitespace and rejects invalid names', () => {
    expect(normalizeNickname('  Colo   Champre ')).toBe('Colo Champre');
    expect(normalizeNickname('a')).toBeNull();
    expect(normalizeNickname('x'.repeat(17))).toBeNull();
    expect(normalizeNickname('bad<name>')).toBeNull();
    expect(normalizeNickname(42)).toBeNull();
  });

  it('rejects an invalid nickname on join without touching the room', () => {
    const h = new Harness();
    const r = h.join('a', '<b>');
    expect(find(r, 'error')?.data).toMatchObject({ code: 'invalid-nickname' });
    expect(h.state?.players).toHaveLength(0);
  });

  it('rejects a duplicate nickname case-insensitively while the holder is connected', () => {
    const h = new Harness();
    h.join('a', 'Colo');
    const r = h.join('b', 'cOLo');
    expect(find(r, 'error')?.data).toMatchObject({ code: 'nickname-taken' });
    expect(h.state?.players).toHaveLength(1);
  });

  it('lets a new socket reuse a name whose holder is gone, keeping team and role', () => {
    const h = new Harness('2vs2');
    h.join('a', 'Colo');
    h.join('b', 'Other');
    const teamBefore = h.state?.players.find((p) => p.id === 'b')?.team;
    h.connected.delete('b'); // page refresh before the close event
    const r = h.join('b2', 'other');
    expect(find(r, 'room-joined')).toBeDefined();
    const names = h.state?.players.map((p) => p.username);
    expect(names).toEqual(['Colo', 'other']);
    expect(h.state?.players.find((p) => p.id === 'b2')?.team).toBe(teamBefore);
  });

  it('keeps one entry per connection when the same socket joins with another name', () => {
    const h = new Harness();
    h.join('a', 'Colo');
    h.join('a', 'Renamed');
    expect(h.state?.players.map((p) => p.username)).toEqual(['Renamed']);
  });
});

describe('join and teams', () => {
  it('sends room-joined to self and lobby-updated to others', () => {
    const h = new Harness('2vs2');
    h.join('a', 'Colo');
    const r = h.join('b', 'Pepe');
    const joined = find(r, 'room-joined');
    expect(joined?.to).toBe('self');
    expect(joined?.data).toMatchObject({ canStart: false, p2pGameActive: false, hostId: 'a' });
    expect(find(r, 'lobby-updated')?.to).toBe('others');
  });

  it('balances players across teams and the first player is the host', () => {
    const h = new Harness('2vs2');
    ['a', 'b', 'c', 'd'].forEach((id) => h.join(id, `Player ${id}`));
    expect(h.state?.players.map((p) => p.team)).toEqual(['team1', 'team2', 'team1', 'team2']);
    expect(h.state?.players[0]?.id).toBe('a');
  });

  it('switch-team moves a player unless the team is full or they are ready', () => {
    const h = new Harness('2vs2');
    ['a', 'b', 'c'].forEach((id) => h.join(id, `Player ${id}`)); // a,c team1; b team2
    h.send('b', 'switch-team');
    expect(h.state?.players.find((p) => p.id === 'b')?.team).toBe('team2'); // team1 is full (2)
    h.send('a', 'switch-team');
    expect(h.state?.players.find((p) => p.id === 'a')?.team).toBe('team2');
    expect(h.state?.players.find((p) => p.id === 'a')?.color).toBe('team2');

    h.send('b', 'player-ready');
    h.send('b', 'switch-team');
    expect(h.state?.players.find((p) => p.id === 'b')?.team).toBe('team2'); // ready: ignored
  });

  it('practice rooms have no teams, random colors and start after a delay', () => {
    const h = new Harness('practica');
    const r = h.join('a', 'Solo');
    const me = h.state?.players[0];
    expect(me?.team).toBeNull();
    expect(me?.isReady).toBe(true);
    expect(me?.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(h.state?.practiceStartAt).toBe(NOW + 1000);
    expect(events(r)).not.toContain('p2p-start-game');

    const start = startPracticeMatch(h.state);
    expect(find(start, 'p2p-start-game')?.data).toMatchObject({ hostId: 'a' });
    expect(start.state?.p2pGameActive).toBe(true);
  });
});

describe('ready and p2p start', () => {
  it('starts only when everybody is ready and both teams are complete', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    h.join('b', 'Pepe');

    const first = h.send('a', 'player-ready');
    expect(events(first)).toEqual(['lobby-updated']);
    expect(h.state?.p2pGameActive).toBe(false);

    const second = h.send('b', 'player-ready');
    expect(events(second)).toEqual(['lobby-updated', 'p2p-start-game']);
    expect(find(second, 'p2p-start-game')?.data).toMatchObject({
      hostId: 'a',
      roomConfig: { duration: 120, mode: '1vs1' },
    });
    expect(h.state).toMatchObject({ p2pGameActive: true, p2pHostId: 'a' });
  });

  it('does not start with an incomplete team', () => {
    const h = new Harness('2vs2');
    h.join('a', 'A1');
    h.join('b', 'B1');
    h.send('a', 'player-ready');
    h.send('b', 'player-ready');
    expect(h.state?.p2pGameActive).toBe(false);
  });

  it('sends p2p-join-active-game to a late joiner and to a ready click mid-match', () => {
    // A free slot is needed: a full room now refuses the late joiner
    const h = new Harness('2vs2');
    h.join('a', 'Colo');
    h.join('b', 'Pepe');
    h.join('x', 'Third');
    h.join('y', 'Fourth');
    for (const id of ['a', 'b', 'x', 'y']) h.send(id, 'player-ready');
    expect(h.state?.p2pGameActive).toBe(true);
    h.drop('y', 'disconnect');
    expect(h.state?.p2pGameActive).toBe(true);

    const late = h.join('c', 'Late');
    expect(find(late, 'p2p-join-active-game')?.to).toBe('self');

    const click = h.send('b', 'player-ready');
    expect(events(click)).toEqual(['p2p-join-active-game']);

    const outsider = h.send('zzz', 'player-ready');
    expect(outsider.effects).toEqual([]);
  });

  it('p2p-game-over releases the room, members only', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    h.join('b', 'Pepe');
    h.send('a', 'player-ready');
    h.send('b', 'player-ready');

    h.send('outsider', 'p2p-game-over');
    expect(h.state?.p2pGameActive).toBe(true);
    h.send('a', 'p2p-game-over');
    expect(h.state).toMatchObject({ p2pGameActive: false, p2pHostId: null });
  });
});

describe('set-team-name', () => {
  it('only the team leader can rename, trimmed to 20 chars', () => {
    const h = new Harness('2vs2');
    ['a', 'b', 'c'].forEach((id) => h.join(id, `Player ${id}`)); // a,c team1; b team2

    h.send('c', 'set-team-name', { team: 'team1', name: 'Hijack' });
    expect(h.state?.teamNames.team1).toBe('Equipo A');
    h.send('a', 'set-team-name', { team: 'team2', name: 'Not mine' });
    expect(h.state?.teamNames.team2).toBe('Equipo B');

    const r = h.send('a', 'set-team-name', { team: 'team1', name: '  ' + 'x'.repeat(30) + '  ' });
    expect(h.state?.teamNames.team1).toBe('x'.repeat(20));
    expect(find(r, 'lobby-updated')?.to).toBe('all');

    h.send('a', 'set-team-name', { team: 'team1', name: '   ' });
    expect(h.state?.teamNames.team1).toBe('x'.repeat(20));
  });
});

describe('leaving', () => {
  function startedMatch() {
    const h = new Harness('1vs1');
    h.join('a', 'Host');
    h.join('b', 'Guest');
    h.send('a', 'player-ready');
    h.send('b', 'player-ready');
    return h;
  }

  it('host leaving an active match closes the room and notifies the remaining members', () => {
    for (const kind of ['leave', 'disconnect'] as const) {
      const h = startedMatch();
      const r = h.drop('a', kind);
      expect(r.state).toBeNull();
      expect(r.audience).toEqual(['b']);
      expect(r.effects).toHaveLength(1);
      expect(r.effects[0]).toMatchObject({ to: 'all', event: 'p2p-room-closed' });
    }
  });

  it('a client leaving an active match tells everyone to drop their snake', () => {
    const h = startedMatch();
    const r = h.drop('b', 'leave');
    expect(find(r, 'p2p-player-left')?.data).toEqual({ playerId: 'b' });
    expect(events(r)).not.toContain('peer-disconnected');
    expect(h.state?.p2pGameActive).toBe(true);
  });

  it('a disconnect also emits peer-disconnected for WebRTC cleanup', () => {
    const h = new Harness('2vs2');
    h.join('a', 'Colo');
    h.join('b', 'Pepe');
    const r = h.drop('b', 'disconnect');
    expect(events(r)).toEqual(['peer-disconnected', 'lobby-updated']);
    expect(find(r, 'peer-disconnected')?.data).toEqual({ peerId: 'b' });
    expect(h.state?.players.map((p) => p.id)).toEqual(['a']);
  });

  it('ignores sockets that never joined', () => {
    const h = new Harness();
    h.join('a', 'Colo');
    const r = h.drop('ghost', 'disconnect');
    expect(r.effects).toEqual([]);
    expect(h.state?.players).toHaveLength(1);
  });

  it('the last player leaving empties the room and starts its expiry clock', () => {
    const h = new Harness();
    expect(expiresAt(h.state as RoomState)).toBe(NOW + 10 * 60 * 1000); // never joined
    h.join('a', 'Colo');
    expect(expiresAt(h.state as RoomState)).toBeNull();
    h.drop('a', 'leave', NOW + 5000);
    expect(h.state?.players).toHaveLength(0);
    expect(h.state?.emptySince).toBe(NOW + 5000);
    expect(expiresAt(h.state as RoomState)).toBe(NOW + 5000 + 2 * 60 * 1000);
  });

  it('joining again cancels the empty-room expiry', () => {
    const h = new Harness();
    h.join('a', 'Colo');
    h.drop('a', 'disconnect');
    h.join('b', 'Colo');
    expect(h.state?.emptySince).toBeNull();
  });
});

describe('signaling relay', () => {
  function pair() {
    const h = new Harness('1vs1');
    h.join('a', 'Host');
    h.join('b', 'Guest');
    return h;
  }

  it('relays offer, answer and candidates between members with the sender id from the server', () => {
    const h = pair();
    const offer = h.send('a', 'rtc-offer', { targetId: 'b', offer: { sdp: 'x' }, fromId: 'spoofed' });
    expect(offer.effects).toEqual([
      { to: { id: 'b' }, event: 'rtc-offer', data: { fromId: 'a', offer: { sdp: 'x' } } },
    ]);
    const answer = h.send('b', 'rtc-answer', { targetId: 'a', answer: { sdp: 'y' } });
    expect(answer.effects[0]).toMatchObject({ to: { id: 'a' }, data: { fromId: 'b', answer: { sdp: 'y' } } });
    const ice = h.send('a', 'rtc-ice-candidate', { targetId: 'b', candidate: { c: 1 } });
    expect(ice.effects[0]).toMatchObject({ event: 'rtc-ice-candidate', data: { fromId: 'a', candidate: { c: 1 } } });
  });

  it('does not relay to a non-member or from a non-member', () => {
    const h = pair();
    expect(h.send('a', 'rtc-offer', { targetId: 'stranger', offer: {} }).effects).toEqual([]);
    expect(h.send('stranger', 'rtc-offer', { targetId: 'a', offer: {} }).effects).toEqual([]);
    expect(h.send('a', 'rtc-offer', { targetId: 42, offer: {} }).effects).toEqual([]);
    expect(h.send('a', 'rtc-offer', null).effects).toEqual([]);
  });

  it('rtc-request-connection uses the validated username and needs a member host', () => {
    const h = pair();
    const r = h.send('b', 'rtc-request-connection', { roomId: 'abc123', hostId: 'a', username: 'Fake' });
    expect(r.effects).toEqual([
      { to: { id: 'a' }, event: 'rtc-request-connection', data: { peerId: 'b', username: 'Guest' } },
    ]);
    expect(h.send('b', 'rtc-request-connection', { hostId: 'stranger' }).effects).toEqual([]);
    expect(h.send('stranger', 'rtc-request-connection', { hostId: 'a' }).effects).toEqual([]);
  });
});

describe('missing room', () => {
  it('join-room answers with a redirecting error, everything else is ignored', () => {
    const r = dispatch(null, 'a', 'join-room', { username: 'Colo' }, {
      now: NOW,
      random: Math.random,
      isConnected: () => true,
    });
    expect(r.effects[0]).toMatchObject({ to: 'self', event: 'error', data: { redirect: true } });
    const other = dispatch(null, 'a', 'player-ready', undefined, {
      now: NOW,
      random: Math.random,
      isConnected: () => true,
    });
    expect(other.effects).toEqual([]);
  });
});

describe('room config whitelist', () => {
  it('falls back to defaults for unknown values', () => {
    const c = parseRoomConfig(formOf({ mode: 'evil', duration: '999', ball: '<x>', hostCountry: 'arg' }));
    expect(c).toEqual({ private: false, duration: 120, mode: '1vs1', ball: 'texture-1', hostCountry: null });
  });

  it('accepts known values', () => {
    const c = parseRoomConfig(
      formOf({ mode: '3vs3', duration: '600', ball: 'texture-12', hostCountry: 'AR', private: 'on' }),
    );
    expect(c).toEqual({ private: true, duration: 600, mode: '3vs3', ball: 'texture-12', hostCountry: 'ar' });
  });
});

describe('ghost reconciliation', () => {
  it('finds players without an open socket and removes them like a disconnect', () => {
    const h = new Harness('2vs2');
    h.join('a', 'Colo');
    h.join('b', 'Pepe');
    expect(ghostIds(h.state, new Set(['a', 'b']))).toEqual([]);

    const ghosts = ghostIds(h.state, new Set(['a']));
    expect(ghosts).toEqual(['b']);
    const r = h.drop('b', 'disconnect');
    expect(events(r)).toEqual(['peer-disconnected', 'lobby-updated']);
    expect(r.audience).toEqual(['a']);
    expect(ghostIds(h.state, new Set(['a']))).toEqual([]);
    // idempotent: a late webSocketClose for the same id changes nothing
    const again = h.drop('b', 'disconnect');
    expect(again.effects).toEqual([]);
    expect(again.state).toBe(h.state);
  });

  it('an emptied room expires, and the last ghost sets the empty clock', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    expect(expiresAt(h.state as RoomState)).toBeNull();
    h.drop('a', 'disconnect', NOW + 5);
    expect(expiresAt(h.state as RoomState)).toBe(NOW + 5 + EMPTY_ROOM_TTL_MS);
  });
});

describe('nextWakeAt', () => {
  it('keeps a safety alarm while players exist', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    expect(nextWakeAt(h.state as RoomState, NOW)).toBe(NOW + SAFETY_ALARM_MS);
  });

  it('uses the TTL when empty and the earliest deadline otherwise', () => {
    const h = new Harness('practica');
    expect(nextWakeAt(h.state as RoomState, NOW)).toBe(NOW + NEVER_JOINED_TTL_MS);
    h.join('a', 'Solo');
    expect(nextWakeAt(h.state as RoomState, NOW)).toBe(NOW + 1000); // practice start
    h.drop('a', 'disconnect');
    expect(nextWakeAt(h.state as RoomState, NOW)).toBe(NOW + 1000);
    const started = startPracticeMatch(h.state);
    expect(started.state?.practiceStartAt).toBeNull();
    expect(nextWakeAt(started.state as RoomState, NOW)).toBe(NOW + EMPTY_ROOM_TTL_MS);
  });
});

describe('practice cap', () => {
  it('refuses the join past MAX_PRACTICE_PLAYERS but lets an existing name rejoin', () => {
    const h = new Harness('practica');
    for (let i = 0; i < MAX_PRACTICE_PLAYERS; i++) h.join(`p${i}`, `Player ${i}`);
    expect(h.state?.players).toHaveLength(MAX_PRACTICE_PLAYERS);

    const refused = h.join('late', 'Late one');
    expect(find(refused, 'error')?.data).toMatchObject({ code: 'room-full' });
    expect(h.state?.players).toHaveLength(MAX_PRACTICE_PLAYERS);

    h.connected.delete('p0'); // stale entry: its owner reconnects under a new id
    h.join('p0-new', 'Player 0');
    expect(h.state?.players).toHaveLength(MAX_PRACTICE_PLAYERS);
  });
});

describe('room capacity', () => {
  it('rejects a new nickname in a full 1vs1 room and changes no state', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    h.join('b', 'Other');
    const before = h.state;
    const r = h.join('c', 'Third');
    expect(find(r, 'error')?.data).toMatchObject({ code: 'room-full', message: ROOM_FULL_MESSAGE });
    expect(r.state).toBe(before);
    expect(h.state?.players).toHaveLength(2);
  });

  it('replaces a stale same-nickname entry even when the room is full', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    h.join('b', 'Other');
    h.connected.delete('b'); // refresh before the close event
    const r = h.join('b2', 'Other');
    expect(find(r, 'room-joined')).toBeDefined();
    expect(h.state?.players.map((p) => p.id)).toEqual(['a', 'b2']);
  });

  it('still answers nickname-taken for a connected same-nickname entry in a full room', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    h.join('b', 'Other');
    const r = h.join('c', 'other');
    expect(find(r, 'error')?.data).toMatchObject({ code: 'nickname-taken' });
    expect(h.state?.players).toHaveLength(2);
  });

  it.each([
    ['2vs2', 4],
    ['3vs3', 6],
  ] as const)('applies to %s rooms (max %i)', (mode, max) => {
    const h = new Harness(mode);
    for (let i = 0; i < max; i++) h.join(`p${i}`, `Player ${i}`);
    expect(h.state?.players).toHaveLength(max);
    const r = h.join('late', 'Late one');
    expect(find(r, 'error')?.data).toMatchObject({ code: 'room-full' });
    expect(h.state?.players).toHaveLength(max);
  });

  it('lets the same socket re-join a full room with the same name', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    h.join('b', 'Other');
    const r = h.join('a', 'Colo');
    expect(find(r, 'room-joined')).toBeDefined();
    expect(h.state?.players.map((p) => p.id)).toEqual(['a', 'b']);
  });

  it('lets the same socket rename in a full room and leaves a single entry', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    h.join('b', 'Other');
    const r = h.join('a', 'Renamed');
    expect(find(r, 'room-joined')).toBeDefined();
    expect(h.state?.players.map((p) => [p.id, p.username])).toEqual([
      ['a', 'Renamed'],
      ['b', 'Other'],
    ]);
  });

  it('keeps the old entry when a rename is rejected', () => {
    const h = new Harness('1vs1');
    h.join('a', 'Colo');
    h.join('b', 'Other');
    const before = h.state;
    const r = h.join('a', 'other');
    expect(find(r, 'error')?.data).toMatchObject({ code: 'nickname-taken' });
    expect(h.state).toBe(before);
    expect(h.state?.players.map((p) => p.username)).toEqual(['Colo', 'Other']);
  });

  it('retakes a slot freed mid-match as a late joiner', () => {
    const h = new Harness('2vs2');
    for (const [id, name] of [['a', 'One'], ['b', 'Two'], ['c', 'Three'], ['d', 'Four']]) h.join(id, name);
    for (const id of ['a', 'b', 'c', 'd']) h.send(id, 'player-ready');
    h.drop('d', 'disconnect');
    expect(h.state?.p2pGameActive).toBe(true);
    const r = h.join('e', 'Fifth');
    expect(find(r, 'p2p-join-active-game')?.to).toBe('self');
    expect(h.state?.players).toHaveLength(4);
  });

  it('refuses practica at exactly MAX_PRACTICE_PLAYERS and accepts one below', () => {
    const h = new Harness('practica');
    for (let i = 0; i < MAX_PRACTICE_PLAYERS - 1; i++) h.join(`p${i}`, `Player ${i}`);
    expect(find(h.join('last', 'Last one'), 'room-joined')).toBeDefined();
    expect(find(h.join('over', 'Over'), 'error')?.data).toMatchObject({ code: 'room-full' });
  });
});

describe('refresh keeps the roster order', () => {
  it('a lobby host refresh keeps players[0] and maps the host id to the new socket', () => {
    const h = new Harness('2vs2');
    h.join('a', 'Host');
    h.join('b', 'Two');
    h.connected.delete('a');
    const r = h.join('a2', 'Host');
    expect(h.state?.players.map((p) => p.id)).toEqual(['a2', 'b']);
    expect((find(r, 'room-joined')?.data as { hostId: string }).hostId).toBe('a2');
  });

  it('a non-host refresh mid-match keeps its index and the match stays active', () => {
    const h = new Harness('2vs2');
    for (const [id, name] of [['a', 'One'], ['b', 'Two'], ['c', 'Three'], ['d', 'Four']]) h.join(id, name);
    for (const id of ['a', 'b', 'c', 'd']) h.send(id, 'player-ready');
    expect(h.state?.p2pGameActive).toBe(true);
    h.connected.delete('b');
    h.join('b2', 'Two');
    expect(h.state?.players.map((p) => p.id)).toEqual(['a', 'b2', 'c', 'd']);
    expect(h.state?.p2pGameActive).toBe(true);
  });

  it('a stale match host replaced mid-match closes the room for everyone, sender included', () => {
    const h = new Harness('2vs2');
    for (const [id, name] of [['a', 'One'], ['b', 'Two'], ['c', 'Three'], ['d', 'Four']]) h.join(id, name);
    for (const id of ['a', 'b', 'c', 'd']) h.send(id, 'player-ready');
    const host = h.state?.p2pHostId as string;
    h.connected.delete(host);
    const name = h.state?.players.find((p) => p.id === host)?.username as string;
    const r = h.join('new', name);
    expect(r.state).toBeNull();
    expect(find(r, 'p2p-room-closed')?.to).toBe('all');
    expect(r.audience).toContain('new');
    expect(r.audience).not.toContain(host);
  });
});

describe('truncateUtf8', () => {
  it('cuts by bytes without splitting characters', () => {
    expect(truncateUtf8('abc', 10)).toBe('abc');
    expect(truncateUtf8('a'.repeat(200), 123)).toHaveLength(123);
    const cut = truncateUtf8('é'.repeat(100), 123); // 2 bytes each
    expect(new TextEncoder().encode(cut).byteLength).toBeLessThanOrEqual(123);
    expect(cut).toBe('é'.repeat(61));
    expect(truncateUtf8('😀'.repeat(50), 123)).toBe('😀'.repeat(30));
  });
});
