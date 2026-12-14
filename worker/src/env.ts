export interface Env {
  /** Static client served from ./public. */
  ASSETS: Fetcher;
  /** One Room Durable Object per match lobby, addressed by room code. */
  ROOMS: DurableObjectNamespace;
  /** Singleton Lobby Durable Object: the public room list. */
  LOBBY: DurableObjectNamespace;
  /** Extra WebSocket origins, comma separated. Unset: only the Worker's own host. */
  ALLOWED_ORIGINS?: string;
}
