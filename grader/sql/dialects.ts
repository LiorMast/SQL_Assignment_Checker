import { execFile } from 'node:child_process';
import path from 'node:path';
import { DEPENDENCY_ERRORS, type Fallback, type StatementRun } from './sandbox';
import { splitStatements } from './split';

export const DIALECTS = ['mysql', 'postgres', 'oracle', 'sqlite'] as const;
export type Dialect = (typeof DIALECTS)[number];
/** As the grader and the student read them. */
export const DIALECT_NAMES: Record<string, string> = { mysql: 'MySQL', postgres: 'PostgreSQL', oracle: 'Oracle', sqlite: 'SQLite' };

/** Syntax error, unknown keyword or function, unknown data type: the errors another dialect's syntax can cause. */
const FALLBACK_ERRORS = new Set([102, 156, 195, 243, 2715]);
/** The fallback holds up every other sandbox (they wait on one lock), so it is bounded. */
const TRANSPILE_TIMEOUT_MS = 10_000;
/** Tests set GRADER_TRANSPILE_TIMEOUT_MS to force a timeout quickly. */
const transpileTimeout = () => Number(process.env.GRADER_TRANSPILE_TIMEOUT_MS) || TRANSPILE_TIMEOUT_MS;
const TOTAL_TIMEOUT_MS = 30_000;

const ROOT = path.resolve(__dirname, '../..');
const PYTHON = path.join(ROOT, '.venv/bin/python');
const SCRIPT = path.join(ROOT, 'tools/transpile.py');

function transpile(sql: string, read: Dialect, timeout: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = execFile(PYTHON, ['-I', SCRIPT], { timeout, maxBuffer: 10_000_000, encoding: 'utf8' }, (error, stdout) => {
      if (error) return resolve(undefined);
      try {
        const out = JSON.parse(stdout) as { ok: boolean; sql?: string };
        resolve(out.ok ? out.sql : undefined);
      } catch {
        resolve(undefined);
      }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify({ sql, read }));
  });
}

/**
 * Tries the statement as MySQL, Postgres, Oracle, then SQLite, transpiled to T-SQL; returns the first that runs.
 * A transpiled statement that fails only for a missing object counts as that dialect's (so the sandbox reruns it
 * later); if none works, or the time budget runs out, the result is a failed run with no dialect.
 */
export async function tryDialects(
  stmt: string,
  run: (sql: string) => Promise<StatementRun>,
): Promise<{ run: StatementRun; dialect?: Dialect; sql?: string }> {
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  let last: StatementRun | undefined;
  for (const dialect of DIALECTS) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    const sql = await transpile(stmt, dialect, Math.min(transpileTimeout(), left));
    if (!sql) continue;
    let result: StatementRun | undefined;
    const parts = splitStatements(sql).statements;
    for (const [i, part] of parts.entries()) {
      result = await run(part);
      // Earlier parts already created objects: another dialect or a later retry would hit "already exists".
      if (!result.ok && i > 0) return { run: { ...result, ok: false } };
      if (!result.ok) break;
    }
    if (!result) continue;
    if (result.ok || (result.error && DEPENDENCY_ERRORS.has(result.error.number))) return { run: result, dialect, sql };
    last = result;
  }
  return { run: last ? { ...last, ok: false } : { index: 0, sql: stmt, ok: false } };
}

/** The sandbox fallback: only for syntax-type errors; any other failure is returned unchanged. */
export const dialectFallback: Fallback = async (stmt, failed, exec) =>
  failed.error && FALLBACK_ERRORS.has(failed.error.number) ? tryDialects(stmt, exec) : { run: failed };
