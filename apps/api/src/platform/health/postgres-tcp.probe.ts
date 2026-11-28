import { createConnection } from 'node:net';
import {
  DatabaseProbe,
  type DatabaseDownReason,
  type DatabaseProbeResult,
} from './database-probe.port';

/**
 * Database reachability probe with no driver installed yet.
 *
 * It opens a real TCP connection to the host and port of `DATABASE_URL` and
 * speaks the first step of the PostgreSQL wire protocol: it sends the v3
 * StartupMessage (with the user and database of the URL) and reads the type byte
 * of the answer.
 *
 * - `R` (AuthenticationRequest): PostgreSQL is up and accepting the startup for
 *   this user/database. Credentials are not verified yet; that is what the real
 *   driver will do when the ORM arrives.
 * - `E` (ErrorResponse): the server answered but rejected the startup, which for
 *   readiness is the same as unavailable.
 *
 * A plain TCP connect would answer "up" for any process listening on the port,
 * so the handshake is what makes this check trustworthy. The probe never throws:
 * a down database must not break the health endpoint.
 */

const DEFAULT_POSTGRES_PORT = 5432;
const PROTOCOL_VERSION_3 = 196608;
const AUTHENTICATION_REQUEST = 0x52;
const ERROR_RESPONSE = 0x45;

export interface PostgresTcpProbeOptions {
  readonly databaseUrl: string;
  readonly timeoutMs: number;
}

export interface DatabaseTarget {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly database: string;
}

export function parseDatabaseTarget(databaseUrl: string): DatabaseTarget | undefined {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    return undefined;
  }
  const user = decodeURIComponent(url.username) || 'postgres';
  const database = decodeURIComponent(url.pathname.replace(/^\//, '')) || user;
  return {
    host: url.hostname.replace(/^\[|\]$/gu, ''),
    port: url.port === '' ? DEFAULT_POSTGRES_PORT : Number(url.port),
    user,
    database,
  };
}

export function buildStartupMessage(target: DatabaseTarget): Buffer {
  const parameters = Buffer.from(`user\0${target.user}\0database\0${target.database}\0\0`, 'utf8');
  const header = Buffer.alloc(8);
  header.writeInt32BE(parameters.length + 8, 0);
  header.writeInt32BE(PROTOCOL_VERSION_3, 4);
  return Buffer.concat([header, parameters]);
}

export class PostgresTcpProbe extends DatabaseProbe {
  constructor(private readonly options: PostgresTcpProbeOptions) {
    super();
  }

  async check(): Promise<DatabaseProbeResult> {
    const target = parseDatabaseTarget(this.options.databaseUrl);
    if (target === undefined) {
      return { status: 'down', reason: 'invalid-url', latencyMs: 0 };
    }

    return await new Promise<DatabaseProbeResult>((resolve) => {
      const startedAt = process.hrtime.bigint();
      const elapsedMs = (): number => Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6);
      const socket = createConnection({ host: target.host, port: target.port });
      let settled = false;

      const settleUp = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        socket.destroy();
        resolve({ status: 'up', latencyMs: elapsedMs() });
      };

      const settleDown = (reason: DatabaseDownReason): void => {
        if (settled) {
          return;
        }
        settled = true;
        socket.destroy();
        resolve({ status: 'down', reason, latencyMs: elapsedMs() });
      };

      socket.setTimeout(this.options.timeoutMs);
      socket.once('connect', () => {
        socket.write(buildStartupMessage(target));
      });
      socket.once('data', (chunk: Buffer) => {
        const messageType = chunk.length > 0 ? chunk[0] : undefined;
        if (messageType === AUTHENTICATION_REQUEST) {
          settleUp();
          return;
        }
        settleDown(messageType === ERROR_RESPONSE ? 'rejected' : 'unexpected-response');
      });
      socket.once('timeout', () => settleDown('timeout'));
      socket.once('error', () => settleDown('unreachable'));
    });
  }
}
