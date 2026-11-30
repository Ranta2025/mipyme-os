import { createConnection, createServer, type Server, type Socket } from 'node:net';

/**
 * A TCP relay that can be "stopped" and "started" again (S34).
 *
 * The integration suite cannot stop the PostgreSQL server it shares with the rest
 * of the run, so this stands in for the network in front of it: the application
 * connects to the relay, the relay forwards to the real server, and `stop()`
 * closes the listening socket and destroys every open connection. From the
 * application's side that is what a PostgreSQL that goes away looks like —
 * existing connections drop and new ones are refused — and `start()` makes the
 * server reachable again on the same port without restarting the application.
 *
 * Test support only: it is never part of the application and never leaves a
 * socket behind (`close()` in the spec's teardown).
 */
export interface TcpRelay {
  /** Port the application connects to; stable across `stop()`/`start()`. */
  readonly port: number;
  /** Uses the URL's own host, port and query (search_path) with the relay port. */
  urlFor(databaseUrl: string): string;
  /** Cuts every connection and refuses new ones: "PostgreSQL is down". */
  stop(): Promise<void>;
  /** Listens again on the same port: "PostgreSQL is back". */
  start(): Promise<void>;
  /** Final teardown. */
  close(): Promise<void>;
}

export interface TcpRelayTarget {
  readonly host: string;
  readonly port: number;
}

function portOf(databaseUrl: string): number {
  const url = new URL(databaseUrl);
  return url.port === '' ? 5432 : Number(url.port);
}

export async function startTcpRelay(target: TcpRelayTarget): Promise<TcpRelay> {
  const sockets = new Set<Socket>();
  let server: Server | undefined;
  let port = 0;

  const track = (socket: Socket): void => {
    sockets.add(socket);
    const forget = (): void => {
      sockets.delete(socket);
    };
    socket.on('close', forget);
    socket.on('error', forget);
  };

  const handle = (incoming: Socket): void => {
    track(incoming);
    const outgoing = createConnection({ host: target.host, port: target.port });
    track(outgoing);

    const cut = (): void => {
      incoming.destroy();
      outgoing.destroy();
    };
    incoming.on('error', cut);
    outgoing.on('error', cut);
    incoming.on('close', cut);
    outgoing.on('close', cut);
    incoming.pipe(outgoing);
    outgoing.pipe(incoming);
  };

  const open = async (): Promise<void> => {
    const created = createServer(handle);
    await new Promise<void>((resolve, reject) => {
      created.once('error', reject);
      created.listen(port, '127.0.0.1', () => {
        const address = created.address();
        if (typeof address === 'object' && address !== null) {
          port = address.port;
        }
        server = created;
        resolve();
      });
    });
  };

  const stop = async (): Promise<void> => {
    const current = server;
    server = undefined;
    for (const socket of sockets) {
      socket.destroy();
    }
    sockets.clear();
    if (current !== undefined) {
      await new Promise<void>((resolve) => {
        current.close(() => {
          resolve();
        });
      });
    }
  };

  await open();

  return {
    get port(): number {
      return port;
    },
    urlFor(databaseUrl: string): string {
      const url = new URL(databaseUrl);
      url.hostname = '127.0.0.1';
      url.port = String(port);
      return url.toString();
    },
    stop,
    start: async () => {
      if (server === undefined) {
        await open();
      }
    },
    close: stop,
  };
}

/** Host and port of a `postgres://` URL, for the relay target. */
export function databaseTargetOf(databaseUrl: string): TcpRelayTarget {
  const url = new URL(databaseUrl);
  return { host: url.hostname, port: portOf(databaseUrl) };
}
