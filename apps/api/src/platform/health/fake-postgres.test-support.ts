import { createServer, type Server, type Socket } from 'node:net';

/**
 * Tiny stand-in for PostgreSQL used by the unit and e2e tests of the database
 * probe. It speaks just enough of the wire protocol to answer a startup packet:
 *
 * - `authenticate`: replies `R` (AuthenticationOk/Request), the healthy answer.
 * - `reject`: replies `E` (ErrorResponse), what PostgreSQL sends when the
 *   user, the password or the database name is wrong.
 * - `silent`: accepts the connection and never answers, to exercise the
 *   timeout path.
 *
 * It never runs in the repository and never needs Docker, so the health tests
 * stay deterministic on a 6 GB machine.
 */
export type FakePostgresBehaviour = 'authenticate' | 'reject' | 'silent';

export interface FakePostgres {
  readonly databaseUrl: string;
  readonly port: number;
  readonly received: Buffer[];
  close(): Promise<void>;
}

/** `R` + length 8 + auth code 0 (AuthenticationOk). */
const AUTHENTICATION_MESSAGE = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);

/** `E` + length 4 (empty ErrorResponse body: enough for the probe). */
const ERROR_MESSAGE = Buffer.from([0x45, 0, 0, 0, 4]);

export async function startFakePostgres(behaviour: FakePostgresBehaviour): Promise<FakePostgres> {
  const received: Buffer[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    if (behaviour === 'silent') {
      return;
    }
    socket.once('data', (chunk: Buffer) => {
      received.push(chunk);
      socket.write(behaviour === 'authenticate' ? AUTHENTICATION_MESSAGE : ERROR_MESSAGE);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    port,
    received,
    databaseUrl: `postgres://mipyme:clave@127.0.0.1:${port}/mipyme_negocio`,
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
