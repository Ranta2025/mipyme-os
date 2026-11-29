import 'reflect-metadata';
import { resolve } from 'node:path';
import { start } from './bootstrap';
import { EnvironmentValidationError } from './platform/config/app.config';
import { loadLocalEnvironmentFile } from './platform/config/local-env';

/**
 * Local development reads a `.env` file: the one next to `apps/api` when the
 * workspace script runs, or the one at the repository root. Node does the
 * parsing, so no dependency is needed, and a real environment variable always
 * wins over the file. Production containers configure the environment directly.
 */
function reportBootFailure(error: unknown): void {
  const entry =
    error instanceof EnvironmentValidationError
      ? {
          time: new Date().toISOString(),
          level: 'error',
          msg: 'config.invalid',
          issues: error.issues.map((issue) => `${issue.variable} ${issue.message}`),
        }
      : {
          time: new Date().toISOString(),
          level: 'error',
          msg: 'boot.failed',
          error: error instanceof Error ? error.message : String(error),
        };
  process.stderr.write(`${JSON.stringify(entry)}\n`);
}

async function main(): Promise<void> {
  loadLocalEnvironmentFile([process.cwd(), resolve(__dirname, '../..')]);
  await start();
}

void main().catch((error: unknown) => {
  reportBootFailure(error);
  // Fail fast: a process with an unusable configuration must not stay alive.
  process.exit(1);
});
