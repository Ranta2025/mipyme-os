import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';

/**
 * Local development reads a `.env` file with Node's own parser (no `dotenv`), and
 * a real environment variable always wins over the file. Production containers
 * configure the environment directly, so the file is never read there.
 *
 * The candidate directories are passed in because the process may run from the
 * workspace directory, from the repository root or from `dist/` in an image.
 */
export function loadLocalEnvironmentFile(candidateDirectories: readonly string[]): void {
  if (process.env['NODE_ENV'] === 'production') {
    return;
  }
  for (const directory of candidateDirectories) {
    const file = join(directory, '.env');
    if (existsSync(file)) {
      loadEnvFile(file);
      return;
    }
  }
  // No local file: the process environment is the only source of configuration.
}
