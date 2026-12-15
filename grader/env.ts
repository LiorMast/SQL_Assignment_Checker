import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { ROOT } from './paths';

/**
 * A setting from the environment, else from ROOT/.env (undefined when empty or missing). parseEnv instead of
 * loadEnvFile: the other keys in .env (passwords) stay out of process.env, and so out of child processes.
 */
export function envValue(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  try {
    return parseEnv(fs.readFileSync(path.join(ROOT, '.env'), 'utf8'))[key] || undefined;
  } catch {
    return undefined; // no .env
  }
}
