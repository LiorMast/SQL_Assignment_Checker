import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import sql from 'mssql';
import { ROOT, runnerPasswordFile } from '../paths';

/** The SQL Server container of docker-compose.yml. */
const HOST = '127.0.0.1';
const PORT = 14330;
const UNREACHABLE = `SQL Server is not reachable on ${HOST}:${PORT} – run "npm run db:up"`;

/** The low-privilege login that runs students' SQL: db_owner of only the sandbox database being run. */
export const RUNNER = 'runner';

function saPassword(): string {
  let password = process.env.MSSQL_SA_PASSWORD;
  if (!password) {
    try {
      // parseEnv instead of loadEnvFile: the other keys in .env (Moodle credentials) stay out of process.env.
      password = parseEnv(fs.readFileSync(path.join(ROOT, '.env'), 'utf8')).MSSQL_SA_PASSWORD;
    } catch {
      // no .env: reported below
    }
  }
  if (!password) throw new Error('MSSQL_SA_PASSWORD is not set – add it to .env (see .env.example)');
  return password;
}

/** Reads the runner's password, creating it on first use. Parallel processes agree on one file:
 *  each writes a temp file and links it into place; link fails if another process got there first. */
function readOrCreateRunnerPassword(): string {
  try {
    return checkedPassword(fs.readFileSync(runnerPasswordFile, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  fs.mkdirSync(path.dirname(runnerPasswordFile), { recursive: true });
  const temp = `${runnerPasswordFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, randomBytes(24).toString('base64url'), { mode: 0o600 });
  try {
    fs.linkSync(temp, runnerPasswordFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return checkedPassword(fs.readFileSync(runnerPasswordFile, 'utf8'));
}

function checkedPassword(text: string): string {
  const password = text.trim();
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(password)) {
    throw new Error(`${runnerPasswordFile} is not a valid runner password – delete it and a new one is made`);
  }
  return password;
}

/** Creates the login if it's missing, and resets its password when it no longer matches the file
 *  (the file was deleted, or the container kept an older login). */
const SYNC_RUNNER = `
DECLARE @sql nvarchar(max);
IF SUSER_ID(N'${RUNNER}') IS NULL
  SET @sql = N'CREATE LOGIN [${RUNNER}] WITH PASSWORD = ' + QUOTENAME(@password, '''') + N', CHECK_POLICY = OFF, DEFAULT_DATABASE = [master]';
ELSE IF NOT EXISTS (SELECT 1 FROM sys.sql_logins WHERE name = N'${RUNNER}' AND PWDCOMPARE(@password, password_hash) = 1)
  SET @sql = N'ALTER LOGIN [${RUNNER}] WITH PASSWORD = ' + QUOTENAME(@password, '''');
IF @sql IS NOT NULL EXEC (@sql);`;

async function syncRunnerLogin(): Promise<string> {
  const password = readOrCreateRunnerPassword();
  const sa = await connect('sa');
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await sa.request().input('password', sql.NVarChar(128), password).query(SYNC_RUNNER);
        return password;
      } catch (error) {
        // 15025: another process created the login at the same moment; the second pass sees it.
        if ((error as sql.RequestError).number !== 15025 || attempt > 1) throw error;
      }
    }
  } finally {
    await sa.close();
  }
}

let runnerReady: Promise<string> | undefined;

function runnerPassword(): Promise<string> {
  runnerReady ??= syncRunnerLogin().catch((error) => {
    runnerReady = undefined;
    throw error;
  });
  return runnerReady;
}

/** Checks that SQL Server answers as sa and that the login `runner` exists with the password in .cache/runner-password. */
export async function ensureServer(): Promise<void> {
  await runnerPassword();
}

/** Opens a connection pool as sa or as runner. Connection failures become one clear English message. */
export async function connect(
  login: 'sa' | typeof RUNNER,
  options: { database?: string; requestTimeout?: number; maxConnections?: number } = {},
): Promise<sql.ConnectionPool> {
  const pool = new sql.ConnectionPool({
    server: HOST,
    port: PORT,
    user: login,
    password: login === 'sa' ? saPassword() : await runnerPassword(),
    database: options.database ?? 'master',
    options: { encrypt: false, trustServerCertificate: true },
    connectionTimeout: 5_000,
    requestTimeout: options.requestTimeout ?? 15_000,
    pool: { min: 0, max: options.maxConnections ?? 1 },
  });
  // Errors of a pooled connection also reach the request that uses it; without a listener they'd crash the process.
  pool.on('error', () => {});
  try {
    return await pool.connect();
  } catch (error) {
    const message = (error as Error).message;
    if ((error as sql.ConnectionError).code !== 'ELOGIN') throw new Error(UNREACHABLE, { cause: error });
    throw new Error(
      login === 'sa'
        ? `SQL Server on ${HOST}:${PORT} rejected the sa login – check MSSQL_SA_PASSWORD in .env (${message})`
        : `SQL Server rejected the ${RUNNER} login for database ${options.database ?? 'master'} (${message})`,
      { cause: error },
    );
  }
}
