import { describe, expect, it } from 'vitest';
import clientSource from '../public/js/socketClient.js?raw';
import { MAX_MESSAGE_BYTES, PROTOCOL_VERSION, RATE_LIMIT } from '../shared/protocol';
import { isOriginAllowed } from '../worker/src/origin';
import { ROOM_ID_PATTERN, generateRoomCode } from '../worker/src/room/config';

describe('protocol constants', () => {
  it('keeps the browser client version in sync with shared/protocol.ts', () => {
    const match = /const PROTOCOL_VERSION = (\d+);/.exec(clientSource);
    expect(match && Number(match[1])).toBe(PROTOCOL_VERSION);
  });

  it('allows SDP-sized messages and ICE bursts', () => {
    expect(MAX_MESSAGE_BYTES).toBe(16384);
    expect(RATE_LIMIT).toEqual({ messages: 300, windowMs: 10_000 });
  });
});

describe('room codes', () => {
  it('generates 6 hex chars', () => {
    for (let i = 0; i < 50; i++) expect(generateRoomCode()).toMatch(ROOM_ID_PATTERN);
  });
});

describe('origin policy', () => {
  it('allows no origin, same host and listed origins only', () => {
    expect(isOriginAllowed(null, 'game.test', undefined)).toBe(true);
    expect(isOriginAllowed('https://game.test', 'game.test', undefined)).toBe(true);
    expect(isOriginAllowed('https://evil.test', 'game.test', undefined)).toBe(false);
    expect(isOriginAllowed('https://evil.test', 'game.test', 'https://evil.test')).toBe(true);
    expect(isOriginAllowed('not a url', 'game.test', undefined)).toBe(false);
  });
});
