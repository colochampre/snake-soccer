/**
 * Room creation config: the same whitelist the old createRoom applied. Anyone can create
 * rooms and these values reach every lobby, so only known values are accepted.
 */
import type { RoomMode } from '../../../shared/protocol';

export const ALLOWED_MODES: readonly RoomMode[] = ['1vs1', '2vs2', '3vs3', 'practica'];
export const ALLOWED_DURATIONS = [120, 300, 600];
export const BALL_PATTERN = /^texture-\d{1,2}$/;
export const COUNTRY_PATTERN = /^[a-z]{2}$/;

export interface RoomConfig {
  private: boolean;
  duration: number;
  mode: RoomMode;
  ball: string;
  hostCountry: string | null;
}

export const ROOM_ID_PATTERN = /^[0-9a-f]{6}$/;

/** 6 hex chars, same format as the old crypto.randomBytes(3).toString('hex'). */
export function generateRoomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

export function parseRoomConfig(form: FormData): RoomConfig {
  const duration = parseInt(field(form, 'duration'), 10);
  const mode = field(form, 'mode');
  const ball = field(form, 'ball');
  const hostCountry = field(form, 'hostCountry');
  return {
    private: field(form, 'private') === 'on',
    duration: ALLOWED_DURATIONS.includes(duration) ? duration : 120,
    mode: (ALLOWED_MODES as readonly string[]).includes(mode) ? (mode as RoomMode) : '1vs1',
    ball: BALL_PATTERN.test(ball) ? ball : 'texture-1',
    hostCountry: /^[a-z]{2}$/i.test(hostCountry) ? hostCountry.toLowerCase() : null,
  };
}
