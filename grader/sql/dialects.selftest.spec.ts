import { execFile } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { dialectFallback, tryDialects } from './dialects';
import { runInSandbox, type StatementRun } from './sandbox';

// Needs the SQL Server container (`npm run db:up`) and .venv with sqlglot.
const sandbox = (label: string) => `s_selftest_dialect_${label}_${process.pid}`;
const run = (label: string, statements: string[]) => runInSandbox(sandbox(label), statements, { fallback: dialectFallback });

test('MySQL AUTO_INCREMENT and ENUM become identity and a CHECK with the Hebrew values', async () => {
  const { runs, catalog } = await run('mysql_enum', ["CREATE TABLE t (id INT AUTO_INCREMENT PRIMARY KEY, d ENUM('צפון','דרום'))"]);
  expect(runs[0]).toMatchObject({ ok: true, dialect: 'mysql' });
  const t = catalog.tables.find((x) => x.name === 't')!;
  expect(t.columns.find((c) => c.name === 'id')!.identity).toBe(true);
  expect(t.checks.some((c) => c.includes("'צפון'"))).toBe(true);
});

test('Postgres SERIAL and BOOLEAN succeed via postgres', async () => {
  const { runs } = await run('pg', ['CREATE TABLE t (id SERIAL PRIMARY KEY, b BOOLEAN)']);
  expect(runs[0]).toMatchObject({ ok: true, dialect: 'postgres' });
});

test('MySQL backticks succeed via mysql', async () => {
  const { runs, catalog } = await run('backtick', ['CREATE TABLE `x` (`a` INT)']);
  expect(runs[0]).toMatchObject({ ok: true, dialect: 'mysql' });
  expect(catalog.tables.map((t) => t.name)).toEqual(['x']);
});

test('true T-SQL is never sent to the transpiler', async () => {
  const { runs } = await run('tsql', ['CREATE TABLE t (id int PRIMARY KEY)', 'CREATE TABLE t (id int)']);
  expect(runs[0].dialect).toBeUndefined();
  // Fails with 2714 (already exists): not a syntax error, so no fallback.
  expect(runs[1]).toMatchObject({ ok: false, error: { number: 2714 } });
  expect(runs[1].dialect).toBeUndefined();
});

test('garbage stays failed with no dialect', async () => {
  const { runs } = await run('garbage', ['FOO BAR BAZ ???']);
  expect(runs[0].ok).toBe(false);
  expect(runs[0].dialect).toBeUndefined();
});

test('a MySQL child table before its MySQL parent: both ok, child retried', async () => {
  const { runs } = await run('order', [
    'CREATE TABLE `child` (`id` INT AUTO_INCREMENT PRIMARY KEY, `pid` INT, FOREIGN KEY (`pid`) REFERENCES `parent`(`id`))',
    'CREATE TABLE `parent` (`id` INT AUTO_INCREMENT PRIMARY KEY)',
  ]);
  expect(runs[0]).toMatchObject({ ok: true, retried: true, dialect: 'mysql' });
  expect(runs[1]).toMatchObject({ ok: true, dialect: 'mysql' });
});

test('Oracle syntax (TO_CHAR, SYSDATE) succeeds via oracle', async () => {
  const { runs } = await run('oracle', ["SELECT TO_CHAR(SYSDATE, 'YYYY')"]);
  expect(runs[0]).toMatchObject({ ok: true, dialect: 'oracle' });
});

test('transpile.py reads sqlite too', async () => {
  const out = await new Promise<string>((resolve) => {
    const child = execFile(path.resolve('.venv/bin/python'), ['-I', path.resolve('tools/transpile.py')], (_e, stdout) => resolve(stdout));
    child.stdin!.end(JSON.stringify({ sql: 'CREATE TABLE s (id INTEGER PRIMARY KEY AUTOINCREMENT)', read: 'sqlite' }));
  });
  expect(JSON.parse(out)).toMatchObject({ ok: true, sql: expect.stringContaining('IDENTITY') });
});

test('a construct sqlglot cannot express in T-SQL stays failed', async () => {
  const { runs } = await run('lossy', ['CREATE TABLE t (a INT)', 'SELECT a FROM t FOR UPDATE SKIP LOCKED']);
  expect(runs[1].ok).toBe(false);
  expect(runs[1].dialect).toBeUndefined();
});

test('a Python error gives ok:false on stdout, never a traceback', async () => {
  const exec = (input: string) =>
    new Promise<string>((resolve) => {
      const child = execFile(path.resolve('.venv/bin/python'), ['-I', path.resolve('tools/transpile.py')], (_e, stdout) => resolve(stdout));
      child.stdin!.end(input);
    });
  expect(JSON.parse(await exec(JSON.stringify({ sql: 'SELECT 1', read: 'klingon' })))).toMatchObject({ ok: false });
  expect(JSON.parse(await exec('not json'))).toMatchObject({ ok: false });
});

test('a transpile timeout returns the original failure', async () => {
  process.env.GRADER_TRANSPILE_TIMEOUT_MS = '1';
  try {
    const { runs } = await run('timeout', ['CREATE TABLE `x` (`a` INT)']);
    expect(runs[0]).toMatchObject({ ok: false, error: { number: 102 } });
    expect(runs[0].dialect).toBeUndefined();
  } finally {
    delete process.env.GRADER_TRANSPILE_TIMEOUT_MS;
  }
});

test('a transpiled statement whose dependency never appears ends ok:false', async () => {
  const { runs } = await run('never', ['CREATE TABLE `c` (`id` INT, `pid` INT, FOREIGN KEY (`pid`) REFERENCES `nowhere`(`id`))']);
  expect(runs[0].ok).toBe(false);
  expect(runs[0].error?.number).toBe(1767);
});

test('a multi-statement transpile that fails midway is not retried in other dialects', async () => {
  const calls: string[] = [];
  const fake = async (sql: string): Promise<StatementRun> => {
    calls.push(sql);
    return calls.length === 1 ? { index: 0, sql, ok: true } : { index: 0, sql, ok: false, error: { number: 208, message: 'x' } };
  };
  const result = await tryDialects('CREATE TABLE `a` (x INT); CREATE TABLE `b` (y INT)', fake);
  expect(calls).toHaveLength(2);
  expect(result.run.ok).toBe(false);
  expect(result.dialect).toBeUndefined();
});

test('in a sandbox, a half-run multi-statement stays failed without a dependency retry', async () => {
  const { runs, catalog } = await run('half', ['CREATE TABLE `a` (x INT); INSERT INTO `nope` VALUES (1)']);
  expect(runs[0].ok).toBe(false);
  expect(runs[0].retried).toBeUndefined();
  expect(catalog.tables.map((t) => t.name)).toEqual(['a']);
});
