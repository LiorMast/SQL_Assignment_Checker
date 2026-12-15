import sql from 'mssql';
import { readCatalog, type Catalog } from './catalog';
import { connect, ensureServer, RUNNER } from './server';

/** The rows a statement returned (its last result set), positional: a query may name two columns alike. */
export interface ResultSet {
  columns: string[];
  rows: unknown[][];
  /** More rows came back than MAX_ROWS: only the first ones are kept. */
  truncated?: boolean;
}

export interface StatementRun {
  /** Position in the statements given to runInSandbox. */
  index: number;
  sql: string;
  ok: boolean;
  /** Only when asked for (`execute(…, { rows: true })`) and the statement returned a result set. */
  result?: ResultSet;
  /** The batch's first error: SQL Server often adds a vaguer one after it ("Could not create constraint…"). */
  error?: { number: number; message: string };
  timedOut?: boolean;
  /** Failed at first and ran on a later pass, after the objects it needs were created. */
  retried?: boolean;
}

/** A run that succeeded only in another dialect carries that dialect and the T-SQL that ran.
 *  On a failed run `dialect` is informational only (the retry pass needs it): count a dialect only when ok === true. */
export type SandboxRun = StatementRun & { dialect?: string; transpiled?: string };

/** Called right after a statement fails with an error (not a timeout), inside the same sandbox; `exec` runs SQL as runner there. */
export type Fallback = (
  stmt: string,
  failed: StatementRun,
  exec: (sql: string) => Promise<StatementRun>,
) => Promise<{ run: StatementRun; dialect?: string; sql?: string }>;

const SANDBOX_NAME = /^s_[a-z0-9_]{1,100}$/;
const STATEMENT_TIMEOUT_MS = 10_000;
/** A query joined into a cross product would otherwise hold its whole result in memory. */
export const MAX_ROWS = 5_000;
/** Sandboxes run one at a time: runner is one login, so two live sandboxes would each be open to the other's runner. */
const LOCK_WAIT_MS = 10 * 60_000;
/** Errors of a statement that needs an object created later in the script: rerun once that object exists. */
export const DEPENDENCY_ERRORS = new Set([1767, 1769, 208, 4902]);
/** What SSMS does when you close the window and choose to commit: a transaction the script left open keeps its
 *  tables instead of losing them with the session. SET NOEXEC OFF first, or a session left in NOEXEC would skip it. */
const COMMIT_OPEN_TRANSACTION = 'SET NOEXEC OFF; IF XACT_STATE() = 1 WHILE @@TRANCOUNT > 0 COMMIT; IF XACT_STATE() = -1 ROLLBACK;';

/**
 * Runs the statements, one by one, as runner in a new database `name`, reads its catalog, then drops it.
 * A statement's error or timeout is recorded in its run and the next statement still runs; a failure of SQL Server
 * itself (unreachable, connection lost) throws.
 */
export async function runInSandbox(
  name: string,
  statements: string[],
  opts: { fallback?: Fallback } = {},
): Promise<{ runs: SandboxRun[]; catalog: Catalog }> {
  return withSandbox(name, async (db) => {
    const runs = await asRunner(db, (pool) => runStatements(pool, statements, opts.fallback));
    // A fresh session: whatever the student left open or switched on in theirs can't hide tables from this read.
    const catalog = await asRunner(db, readCatalog);
    return { runs, catalog };
  });
}

/**
 * Creates the database `name` for runner, gives it to fn (open sessions there with asRunner), then drops it. Holds
 * the server-wide sandbox lock throughout; a failure of SQL Server itself throws.
 */
export async function withSandbox<T>(name: string, fn: (database: string) => Promise<T>): Promise<T> {
  if (!SANDBOX_NAME.test(name)) throw new Error(`Invalid sandbox database name ${JSON.stringify(name)} (expected ${SANDBOX_NAME})`);
  await ensureServer();
  return withSandboxLock(async (sa) => {
    await dropLeftoverSandboxes(sa);
    await createSandbox(sa, name);
    try {
      return await fn(name);
    } finally {
      await dropSandbox(sa, name);
    }
  });
}

/**
 * Runs fn with an sa pool while holding the server-wide sandbox lock (sp_getapplock in master, owned by an open
 * transaction, so it ends with the rollback or with the connection if the process dies).
 */
export async function withSandboxLock<T>(fn: (sa: sql.ConnectionPool) => Promise<T>): Promise<T> {
  // Two connections: one holds the lock's transaction, the other does the work.
  const sa = await connect('sa', { maxConnections: 2, requestTimeout: LOCK_WAIT_MS + 30_000 });
  try {
    const lock = new sql.Transaction(sa);
    await lock.begin();
    try {
      const { recordset } = await new sql.Request(lock).query(
        `DECLARE @r int; EXEC @r = sp_getapplock @Resource = N'grader-sql-sandbox', @LockMode = N'Exclusive', @LockOwner = N'Transaction', @LockTimeout = ${LOCK_WAIT_MS}; SELECT @r AS r;`,
      );
      if (recordset[0].r < 0) throw new Error(`Waited ${LOCK_WAIT_MS / 60_000} minutes for another sandbox to finish on SQL Server; giving up`);
      return await fn(sa);
    } finally {
      await lock.rollback().catch(() => {});
    }
  } finally {
    await sa.close();
  }
}

/** Sandboxes left by a process that died: runner is still db_owner there, and only the lock holder has a live one. */
async function dropLeftoverSandboxes(sa: sql.ConnectionPool): Promise<void> {
  const { recordset } = await sa.request().query<{ name: string }>(`SELECT name FROM sys.databases WHERE name LIKE N's[_]%'`);
  for (const { name } of recordset) if (SANDBOX_NAME.test(name)) await dropSandbox(sa, name);
}

/** Hebrew_CI_AS keeps Hebrew in varchar literals ('צפון' in a CHECK) instead of turning it into '????'.
 *  BACKUP is denied because db_owner may otherwise write backup files anywhere in the container. */
async function createSandbox(sa: sql.ConnectionPool, name: string): Promise<void> {
  await sa.request().batch(`CREATE DATABASE [${name}] COLLATE Hebrew_CI_AS`);
  await sa
    .request()
    .batch(
      `EXEC [${name}].sys.sp_executesql N'CREATE USER [${RUNNER}] FOR LOGIN [${RUNNER}]; ALTER ROLE [db_owner] ADD MEMBER [${RUNNER}]; DENY BACKUP DATABASE, BACKUP LOG TO [${RUNNER}];'`,
    );
}

/** SINGLE_USER WITH ROLLBACK IMMEDIATE ends any runner session still in the database. An OFFLINE database
 *  is brought back first, since dropping it offline would leave its files behind and block the name. */
async function dropSandbox(sa: sql.ConnectionPool, name: string): Promise<void> {
  await sa.request().input('name', sql.NVarChar(128), name).query(`
IF DB_ID(@name) IS NOT NULL
BEGIN
  IF DATABASEPROPERTYEX(@name, 'Status') = N'OFFLINE' ALTER DATABASE [${name}] SET ONLINE;
  ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
  DROP DATABASE [${name}];
END`);
}

/** Runs fn on a runner pool of one connection (one session, like an SSMS window), then closes it.
 *  The close is bounded: the drop that follows ends a session that hangs anyway. */
export async function asRunner<T>(database: string, fn: (pool: sql.ConnectionPool) => Promise<T>): Promise<T> {
  const pool = await connect(RUNNER, { database, requestTimeout: STATEMENT_TIMEOUT_MS });
  try {
    return await fn(pool);
  } finally {
    await Promise.race([pool.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2_000).unref())]);
  }
}

async function runStatements(pool: sql.ConnectionPool, statements: string[], fallback?: Fallback): Promise<SandboxRun[]> {
  const attempt = async (stmt: string, index: number): Promise<SandboxRun> => {
    const run = await execute(pool, stmt, index);
    if (run.ok || !run.error || !fallback) return run;
    const alt = await fallback(stmt, run, (other) => execute(pool, other, index));
    // A transpiled statement that fails only for a missing object keeps its dialect, so the retry pass reruns it.
    if (!alt.run.ok && !(alt.dialect && alt.run.error && DEPENDENCY_ERRORS.has(alt.run.error.number))) return run;
    return { ...alt.run, index, sql: stmt, ...(alt.dialect && { dialect: alt.dialect }), ...(alt.sql && { transpiled: alt.sql }) };
  };

  const runs: SandboxRun[] = [];
  for (const [index, stmt] of statements.entries()) runs.push(await attempt(stmt, index));

  // Dependency order: rerun what failed for a missing object, pass after pass while a pass makes progress
  // (a chain written child-first needs one pass per level).
  for (let progress = true; progress; ) {
    progress = false;
    for (const run of runs) {
      if (run.ok || !run.error || !DEPENDENCY_ERRORS.has(run.error.number)) continue;
      const again = await attempt(run.sql, run.index);
      runs[run.index] = again.ok ? { ...again, retried: true } : again;
      progress ||= again.ok;
    }
  }

  // Same session, before it closes (closing would roll the transaction back).
  const end = await execute(pool, COMMIT_OPEN_TRANSACTION, statements.length);
  if (!end.ok) throw new Error(`Could not commit the transaction the script left open: ${end.timedOut ? 'timed out' : end.error?.message}`);
  return runs;
}

/**
 * Runs one statement in the pool's session, stopped after 10 seconds. With `rows`, the last result set it returned is
 * kept (at most MAX_ROWS rows). A statement's error or timeout is its run; a broken connection throws.
 */
export async function execute(pool: sql.ConnectionPool, stmt: string, index: number, opts: { rows?: boolean } = {}): Promise<StatementRun> {
  const request = pool.request();
  if (opts.rows) request.arrayRowMode = true;
  // The pool's requestTimeout only limits the wait for the first reply: a loop that keeps reporting
  // "1 row affected" would run forever. This cancels at 10 s of wall time (if the cancel itself stalls,
  // the driver drops the connection and the pool opens a new one for the next statement).
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    request.cancel();
  }, STATEMENT_TIMEOUT_MS);
  try {
    // batch, not query: query wraps the text in sp_executesql, which would undo the session's SET options
    // and drop its #temp tables after each statement.
    const out = await request.batch(stmt);
    const result = opts.rows ? lastResultSet(out) : undefined;
    return { index, sql: stmt, ok: true, ...(result && { result }) };
  } catch (error) {
    if (timedOut || (error instanceof sql.RequestError && error.code === 'ETIMEOUT')) return { index, sql: stmt, ok: false, timedOut: true };
    const serverError = statementError(error);
    if (serverError) return { index, sql: stmt, ok: false, error: serverError };
    throw new Error(`Lost the connection to SQL Server while running the sandbox: ${(error as Error).message}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

/** In arrayRowMode each recordset's rows are arrays, and its `columns` is an array of its columns' metadata, in order. */
function lastResultSet(out: sql.IResult<unknown>): ResultSet | undefined {
  const sets = out.recordsets as unknown as (unknown[][] & { columns?: { name: string }[] })[];
  const last = sets.at(-1);
  if (!last?.columns) return undefined;
  return { columns: last.columns.map((c) => c.name), rows: last.slice(0, MAX_ROWS), ...(last.length > MAX_ROWS && { truncated: true }) };
}

/** SQL Server's errors for the statement, or undefined when the error isn't SQL Server's (a broken connection). */
function statementError(error: unknown): StatementRun['error'] {
  if (!(error instanceof sql.RequestError) || typeof error.number !== 'number') return undefined;
  const preceding = (error as sql.RequestError & { precedingErrors?: sql.RequestError[] }).precedingErrors ?? [];
  const all = [...preceding, error].filter((e) => typeof e.number === 'number');
  return { number: all[0].number!, message: all.map((e) => e.message).join('\n') };
}
