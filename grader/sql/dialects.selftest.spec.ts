import { expect, test } from '@playwright/test';
import { dialectFallback } from './dialects';
import { runInSandbox } from './sandbox';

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
