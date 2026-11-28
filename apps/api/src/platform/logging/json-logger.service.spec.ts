import { describe, expect, it } from 'vitest';
import type { LogLevel } from '../config/app.config';
import { type LogSink, JsonLoggerService } from './json-logger.service';

interface CapturedLine {
  readonly line: string;
  readonly level: LogLevel;
}

function capture(): { sink: LogSink; lines: CapturedLine[] } {
  const lines: CapturedLine[] = [];
  return {
    lines,
    sink: {
      write: (line, level) => {
        lines.push({ line, level });
      },
    },
  };
}

function parse(line: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`not a JSON object: ${line}`);
  }
  return parsed as Record<string, unknown>;
}

describe('JsonLoggerService', () => {
  it('writes one JSON line per event with time, level, message and fields', () => {
    const { sink, lines } = capture();
    const logger = new JsonLoggerService('info', sink);

    logger.record('info', 'http.request', { requestId: 'req-1', statusCode: 200 });

    expect(lines).toHaveLength(1);
    const entry = parse(lines[0]!.line);
    expect(entry['level']).toBe('info');
    expect(entry['msg']).toBe('http.request');
    expect(entry['requestId']).toBe('req-1');
    expect(entry['statusCode']).toBe(200);
    expect(typeof entry['time']).toBe('string');
    expect(new Date(String(entry['time'])).toISOString()).toBe(entry['time']);
  });

  it('keeps every event on a single line', () => {
    const { sink, lines } = capture();
    const logger = new JsonLoggerService('info', sink);

    logger.record('info', 'multiline', { detail: 'primera\nsegunda' });

    expect(lines[0]!.line).not.toContain('\n');
  });

  it('filters by level, letting the configured level and everything above it through', () => {
    const { sink, lines } = capture();
    const logger = new JsonLoggerService('warn', sink);

    logger.record('debug', 'debug.event');
    logger.record('info', 'info.event');
    logger.record('warn', 'warn.event');
    logger.record('error', 'error.event');

    expect(lines.map((entry) => parse(entry.line)['msg'])).toEqual(['warn.event', 'error.event']);
  });

  it('sends error events to the error channel with the stack', () => {
    const { sink, lines } = capture();
    const logger = new JsonLoggerService('info', sink);

    logger.error(new Error('boom'));

    expect(lines).toHaveLength(1);
    expect(lines[0]!.level).toBe('error');
    const entry = parse(lines[0]!.line);
    expect(entry['msg']).toBe('boom');
    expect(String(entry['stack'])).toContain('boom');
  });

  it('implements the Nest logger contract used during bootstrap', () => {
    const { sink, lines } = capture();
    const logger = new JsonLoggerService('debug', sink);

    logger.log('Nest application successfully started', 'NestFactory');
    logger.warn('aviso', 'Config');
    logger.debug('depuracion');
    logger.verbose('detalle');

    expect(lines.map((entry) => parse(entry.line))).toEqual([
      expect.objectContaining({ level: 'info', msg: 'Nest application successfully started' }),
      expect.objectContaining({ level: 'warn', msg: 'aviso', context: 'Config' }),
      expect.objectContaining({ level: 'debug', msg: 'depuracion' }),
      expect.objectContaining({ level: 'debug', msg: 'detalle' }),
    ]);
  });

  it('serializes non-string messages without throwing', () => {
    const { sink, lines } = capture();
    const logger = new JsonLoggerService('info', sink);
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;

    logger.log({ a: 1 });
    logger.log(circular);

    expect(lines).toHaveLength(2);
    expect(parse(lines[1]!.line)['msg']).toBe('[objeto sin serializar]');
  });
});
