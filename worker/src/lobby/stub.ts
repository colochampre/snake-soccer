import type { Env } from '../env';

/** The Lobby is a singleton: every caller addresses it by the same name. */
export function lobbyStub(env: Env): DurableObjectStub {
  return env.LOBBY.get(env.LOBBY.idFromName('lobby'));
}
