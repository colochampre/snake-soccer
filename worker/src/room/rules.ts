/**
 * Pure room rules ported from the old Express server. No Workers APIs in here.
 */
import type { Player, RoomMode, TeamId } from '../../../shared/protocol';

export const NICKNAME_RULES_MESSAGE =
  'El apodo debe tener entre 2 y 16 caracteres: letras, números, espacios, _ o -.';
export const NICKNAME_TAKEN_MESSAGE = 'Ese apodo ya está en uso en esta sala. Elige otro.';
export const ROOM_NOT_FOUND_MESSAGE = 'Sala no encontrada';
export const ROOM_FULL_MESSAGE = 'La sala está llena.';
export const HOST_LEFT_MESSAGE = 'El host se ha desconectado. La sala ha sido cerrada.';

/** Practice rooms have no per-mode limit; this bounds them. */
export const MAX_PRACTICE_PLAYERS = 32;

/** Cuts text to at most `maxBytes` of UTF-8 without splitting a character (close reasons). */
export function truncateUtf8(text: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const size = encoder.encode(ch).byteLength;
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

/** Returns the cleaned nickname, or null when it is not valid. */
export function normalizeNickname(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const nickname = raw.replace(/\s+/g, ' ').trim();
  if (nickname.length < 2 || nickname.length > 16) return null;
  if (!/^[\p{L}\p{N} _-]+$/u.test(nickname)) return null;
  return nickname;
}

export function getMaxPlayers(mode: RoomMode): number | null {
  switch (mode) {
    case '1vs1':
      return 2;
    case '2vs2':
      return 4;
    case '3vs3':
      return 6;
    case 'practica':
      return null;
    default:
      return 2;
  }
}

/** The same value is both the minimum and the maximum per team. */
export function getPlayersPerTeam(mode: RoomMode): number {
  if (mode === '2vs2') return 2;
  if (mode === '3vs3') return 3;
  return 1;
}

export function generateVibrantColor(random: () => number = Math.random): string {
  const hue = Math.floor(random() * 360);
  const saturation = 65 + Math.floor(random() * 35);
  const lightness = 45 + Math.floor(random() * 25);
  const h = hue / 360;
  const s = saturation / 100;
  const l = lightness / 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => {
    const k = (n + h * 12) % 12;
    return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function assignTeam(mode: RoomMode, players: Player[]): TeamId | null {
  if (mode === 'practica') return null;
  const t1 = players.filter((p) => p.team === 'team1').length;
  const t2 = players.filter((p) => p.team === 'team2').length;
  return t1 <= t2 ? 'team1' : 'team2';
}

export function getTeamColor(team: TeamId | null): string {
  if (team === 'team1') return 'team1';
  if (team === 'team2') return 'team2';
  return 'default';
}

export function canStartGame(mode: RoomMode, players: Player[]): boolean {
  if (players.length === 0) return false;
  if (!players.every((p) => p.isReady)) return false;
  if (mode === 'practica') return players.some((p) => p.role === 'player');
  const min = getPlayersPerTeam(mode);
  const t1 = players.filter((p) => p.team === 'team1').length;
  const t2 = players.filter((p) => p.team === 'team2').length;
  return t1 >= min && t2 >= min;
}
