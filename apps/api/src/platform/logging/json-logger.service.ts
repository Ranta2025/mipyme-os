import type { LoggerService } from '@nestjs/common';
import type { LogLevel } from '../config/app.config';

/** Where a JSON log line goes; replaceable so tests never write to stdout. */
export interface LogSink {
  write(line: string, level: LogLevel): void;
}

/** Writes to stdout, and to stderr for errors so `docker logs` and CI keep them apart. */
export const processLogSink: LogSink = {
  write(line, level) {
    const stream = level === 'error' ? process.stderr : process.stdout;
    stream.write(`${line}\n`);
  },
};

const SEVERITY: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };

export function isLogLevelEnabled(level: LogLevel, threshold: LogLevel): boolean {
  return SEVERITY[level] <= SEVERITY[threshold];
}

function messageOf(message: unknown): string {
  if (typeof message === 'string') {
    return message;
  }
  if (message instanceof Error) {
    return message.message;
  }
  try {
    return JSON.stringify(message) ?? '[objeto sin serializar]';
  } catch {
    return '[objeto sin serializar]';
  }
}

function contextOf(context: unknown): Record<string, unknown> {
  return typeof context === 'string' ? { context } : {};
}

/**
 * Structured logger: one JSON object per line, so a log collector can index the
 * fields instead of parsing prose. It also implements Nest's `LoggerService`,
 * so framework logs and application logs share the same shape and level filter.
 */
export class JsonLoggerService implements LoggerService {
  constructor(
    private readonly threshold: LogLevel = 'info',
    private readonly sink: LogSink = processLogSink,
  ) {}

  record(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
    if (!isLogLevelEnabled(level, this.threshold)) {
      return;
    }
    this.sink.write(JSON.stringify({ time: new Date().toISOString(), level, msg: event, ...fields }), level);
  }

  log(message: unknown, context?: unknown): void {
    this.record('info', messageOf(message), contextOf(context));
  }

  warn(message: unknown, context?: unknown): void {
    this.record('warn', messageOf(message), contextOf(context));
  }

  debug(message: unknown, context?: unknown): void {
    this.record('debug', messageOf(message), contextOf(context));
  }

  verbose(message: unknown, context?: unknown): void {
    this.record('debug', messageOf(message), contextOf(context));
  }

  error(message: unknown, stackOrContext?: unknown, context?: unknown): void {
    const fields = contextOf(context);
    const stack =
      typeof stackOrContext === 'string'
        ? stackOrContext
        : message instanceof Error
          ? message.stack
          : undefined;
    if (stack !== undefined) {
      fields['stack'] = stack;
    }
    this.record('error', messageOf(message), fields);
  }
}
