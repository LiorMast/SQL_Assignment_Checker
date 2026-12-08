import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { exercises } from '../../exercises/registry';
import { moodleDir, ROOT } from '../../grader/paths';
import { ensureServer } from '../../grader/sql/server';
import { sendJson, type Router } from '../http';
import { isWslNat, lanIPv4 } from '../server';

const run = promisify(execFile);
const PROBE_TIMEOUT_MS = 3000;

/** `claude --version` (the AI step's tool); null when it is missing or does not answer. */
async function claudeVersion(): Promise<string | null> {
  try {
    const { stdout } = await run(process.env.GRADER_CLAUDE_BIN || 'claude', ['--version'], { timeout: PROBE_TIMEOUT_MS });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** Whether the project's Python (`npm run setup:py`) can import sqlglot. */
async function sqlglotPresent(): Promise<boolean> {
  const python = path.join(ROOT, '.venv', 'bin', 'python');
  if (!fs.existsSync(python)) return false;
  try {
    await run(python, ['-I', '-c', 'import sqlglot'], { timeout: PROBE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

/** The gist of an `ensureServer` failure, in Hebrew (the English text may name paths or passwords' locations only, never values). */
function sqlProblem(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/not reachable/.test(message)) return 'SQL Server לא זמין. להריץ npm run db:up';
  if (/MSSQL_SA_PASSWORD is not set/.test(message)) return 'חסרה הסיסמה MSSQL_SA_PASSWORD בקובץ .env';
  if (/rejected/.test(message)) return 'SQL Server דחה את ההתחברות. לבדוק את MSSQL_SA_PASSWORD ב-.env';
  if (/timed out/.test(message)) return 'SQL Server לא ענה בזמן';
  return 'בדיקת SQL Server נכשלה';
}

async function sqlStatus(): Promise<{ ok: boolean; problem?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), PROBE_TIMEOUT_MS);
  });
  try {
    await Promise.race([ensureServer(), timeout]);
    return { ok: true };
  } catch (error) {
    return { ok: false, problem: sqlProblem(error) };
  } finally {
    clearTimeout(timer);
  }
}

/** The worksheets (`exercises/<ex>/moodle/*.csv`) found for each exercise. */
function worksheets(): { exercise: string; files: string[] }[] {
  return Object.keys(exercises).map((exercise) => {
    try {
      return { exercise, files: fs.readdirSync(moodleDir(exercise)).filter((f) => f.toLowerCase().endsWith('.csv')).sort() };
    } catch {
      return { exercise, files: [] };
    }
  });
}

/** `GET /api/settings`: what the grader needs on this machine, and the addresses the GUI answers on. */
export function registerSettingsApi(router: Router, server: { port(): number; lan: boolean }): void {
  router.add('GET', '/api/settings', async (_req, res) => {
    const port = server.port();
    const [claude, sql, sqlglot] = await Promise.all([claudeVersion(), sqlStatus(), sqlglotPresent()]);
    sendJson(res, 200, {
      claude,
      sql,
      sqlglot,
      worksheets: worksheets(),
      // The addresses other devices would use, only when the server listens on them (`npm run gui -- --lan`).
      urls: server.lan ? lanIPv4().map((ip) => `http://${ip}:${port}`) : [],
      wslNat: server.lan && isWslNat(),
      port,
    });
  });
}
