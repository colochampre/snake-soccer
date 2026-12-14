/** WebSocket helpers shared by the Durable Objects. */
import { CLOSE_CODE, type ServerMessage } from '../../shared/protocol';
import { truncateUtf8 } from './room/rules';

export const encode = (message: ServerMessage): string => JSON.stringify(message);
export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

/** Accepts the socket only to explain the refusal (the browser cannot read a failed upgrade). */
export function refuseSocket(message: ServerMessage, code: number): Response {
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();
  server.send(encode(message));
  server.close(code, message.event === 'error' ? truncateUtf8(message.data.message, 123) : 'refused');
  return new Response(null, { status: 101, webSocket: client });
}

export function refuseProtocolMismatch(): Response {
  return refuseSocket(
    {
      event: 'error',
      data: { code: 'protocol-mismatch', message: 'Versión desactualizada. Recarga la página.' },
    },
    CLOSE_CODE.PROTOCOL_MISMATCH,
  );
}
