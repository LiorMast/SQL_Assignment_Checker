import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { splitBatches, splitStatements } from './split';
import { asRunner, execute, MAX_ROWS, runInSandbox, withSandbox, withSandboxLock, type Fallback, type StatementRun } from './sandbox';
import { connect, ensureServer } from './server';

// The sandbox tests need the SQL Server container (`npm run db:up`). Sandboxes run one at a time
// (a server-side lock), so a test may wait for the 10 s timeout test running in another worker.
const sandbox = (label: string) => `s_selftest_${label}_${process.pid}`;
const tableNames = (catalog: { tables: { name: string }[] }) => catalog.tables.map((t) => t.name);

test('splits on GO and statements', () => {
  const script = [
    "CREATE TABLE A (id int PRIMARY KEY, note nvarchar(20) DEFAULT N'a;b');",
    'CREATE TABLE [B;1] (id int); INSERT INTO A (id) VALUES (1)',
    'GO',
    '-- C: this comment has a ; and CREATE TABLE in it',
    'CREATE TABLE C (',
    '  id int,',
    '  CONSTRAINT ck CHECK (id IN (1, 2))',
    ')',
    'INSERT INTO C VALUES (1)',
    'UPDATE C SET id = 2',
    'DELETE FROM C',
    'go ;',
    '/* CREATE TABLE Ignored (x int); */',
    'ALTER TABLE C ADD name varchar(10)',
    'DROP TABLE [B;1]',
  ].join('\n');
  expect(splitStatements(script)).toEqual({
    statements: [
      "CREATE TABLE A (id int PRIMARY KEY, note nvarchar(20) DEFAULT N'a;b');",
      'CREATE TABLE [B;1] (id int);',
      'INSERT INTO A (id) VALUES (1)',
      '-- C: this comment has a ; and CREATE TABLE in it\nCREATE TABLE C (\n  id int,\n  CONSTRAINT ck CHECK (id IN (1, 2))\n)',
      'INSERT INTO C VALUES (1)',
      'UPDATE C SET id = 2',
      'DELETE FROM C',
      '/* CREATE TABLE Ignored (x int); */\nALTER TABLE C ADD name varchar(10)',
      'DROP TABLE [B;1]',
    ],
    removed: [],
  });
});

test('GO with a count or a trailing comment separates statements', () => {
  const script = ['CREATE TABLE A (x int)', 'GO -- next table', 'CREATE TABLE B (x int)', '  go 2  ', 'CREATE TABLE C (x int)', 'GO 3; -- three times', '-- D', 'CREATE TABLE D (x int)'].join('\n');
  // GO 2 runs its batch twice in SSMS; here it is a separator, and the batch runs once. The comment on the next line stays.
  expect(splitStatements(script).statements).toEqual(['CREATE TABLE A (x int)', 'CREATE TABLE B (x int)', 'CREATE TABLE C (x int)', '-- D\nCREATE TABLE D (x int)']);
});

test('splitBatches keeps each GO batch whole (its variables live on) and drops only the database setup', () => {
  const script = 'USE Fleet;\nDECLARE @d date = GETDATE()\nSELECT * FROM T WHERE d < @d\nGO\nCREATE VIEW V AS SELECT 1 AS x\nGO\n\nSELECT * FROM V';
  expect(splitBatches(script)).toEqual({
    batches: ['DECLARE @d date = GETDATE()\nSELECT * FROM T WHERE d < @d', 'CREATE VIEW V AS SELECT 1 AS x', 'SELECT * FROM V'],
    removed: ['USE Fleet;'],
  });
  expect(splitBatches('SELECT 1 -- the answer')).toEqual({ batches: ['SELECT 1 -- the answer'], removed: [] });
});

test('keeps IF bodies, ALTER TABLE clauses and module bodies whole', () => {
  const script = [
    "IF OBJECT_ID('dbo.T', 'U') IS NOT NULL",
    'DROP TABLE dbo.T',
    'CREATE TABLE T (id int, d date)',
    'ALTER TABLE T',
    'ALTER COLUMN d datetime NOT NULL',
    'ALTER TABLE T',
    'DROP COLUMN d',
    'DROP TABLE IF EXISTS U',
    'CREATE TABLE U (id int)',
    "IF EXISTS (SELECT 1 FROM sys.tables WHERE name = 'V')",
    'BEGIN',
    '  DROP TABLE V;',
    "  PRINT 'dropped';",
    'END',
    'ELSE',
    "  PRINT 'none'",
    'CREATE TABLE V (id int)',
    'GO',
    'CREATE PROCEDURE p AS',
    'BEGIN',
    '  INSERT INTO T (id) VALUES (1);',
    '  UPDATE T SET id = CASE WHEN id > 0 THEN 2 END;',
    'END',
    'GO',
    'CREATE TRIGGER tr ON T AFTER INSERT AS',
    'UPDATE T SET id = 3;',
    'DELETE FROM T WHERE id = 4;',
  ].join('\n');
  expect(splitStatements(script).statements).toEqual([
    "IF OBJECT_ID('dbo.T', 'U') IS NOT NULL\nDROP TABLE dbo.T",
    'CREATE TABLE T (id int, d date)',
    'ALTER TABLE T\nALTER COLUMN d datetime NOT NULL',
    'ALTER TABLE T\nDROP COLUMN d',
    'DROP TABLE IF EXISTS U',
    'CREATE TABLE U (id int)',
    "IF EXISTS (SELECT 1 FROM sys.tables WHERE name = 'V')\nBEGIN\n  DROP TABLE V;\n  PRINT 'dropped';\nEND\nELSE\n  PRINT 'none'",
    'CREATE TABLE V (id int)',
    'CREATE PROCEDURE p AS\nBEGIN\n  INSERT INTO T (id) VALUES (1);\n  UPDATE T SET id = CASE WHEN id > 0 THEN 2 END;\nEND',
    'CREATE TRIGGER tr ON T AFTER INSERT AS\nUPDATE T SET id = 3;\nDELETE FROM T WHERE id = 4;',
  ]);
});

test('strips CREATE DATABASE / USE / GO and still runs', async () => {
  const script = [
    "IF DB_ID('Shop') IS NOT NULL DROP DATABASE Shop",
    'GO',
    'CREATE DATABASE Shop',
    'GO',
    'ALTER DATABASE Shop SET RECOVERY SIMPLE',
    'USE Shop;',
    'GO',
    'CREATE TABLE Customers (id int PRIMARY KEY, name nvarchar(50) NOT NULL)',
    'CREATE TABLE Orders (id int PRIMARY KEY, customerId int REFERENCES Customers(id))',
    'GO',
  ].join('\n');
  const { statements, removed } = splitStatements(script);
  expect(removed).toEqual([
    "IF DB_ID('Shop') IS NOT NULL DROP DATABASE Shop",
    'CREATE DATABASE Shop',
    'ALTER DATABASE Shop SET RECOVERY SIMPLE',
    'USE Shop;',
  ]);
  expect(statements).toEqual([
    'CREATE TABLE Customers (id int PRIMARY KEY, name nvarchar(50) NOT NULL)',
    'CREATE TABLE Orders (id int PRIMARY KEY, customerId int REFERENCES Customers(id))',
  ]);
  const { runs, catalog } = await runInSandbox(sandbox('strip'), statements);
  expect(runs.map((r) => r.ok)).toEqual([true, true]);
  expect(tableNames(catalog)).toEqual(['Customers', 'Orders']);
});

test('per-statement errors keep later statements running', async () => {
  const { runs, catalog } = await runInSandbox(sandbox('errors'), [
    'CREATE TABLE A (id int PRIMARY KEY)',
    'CREATE TABLE B (id int,, name varchar(10))',
    'INSERT INTO A VALUES (1), (1)',
    'CREATE TABLE C (id int REFERENCES A(id))',
  ]);
  expect(runs.map((r) => [r.index, r.ok])).toEqual([[0, true], [1, false], [2, false], [3, true]]);
  expect(runs[1].error?.number).toBe(102);
  expect(runs[2].error?.number).toBe(2627);
  expect(runs[2].error?.message).toContain('PRIMARY KEY');
  expect(runs[1].sql).toBe('CREATE TABLE B (id int,, name varchar(10))');
  expect(tableNames(catalog)).toEqual(['A', 'C']);
});

test('child table before parent succeeds on retry with retried=true', async () => {
  const { runs, catalog } = await runInSandbox(sandbox('retry'), [
    'CREATE TABLE OrderLines (orderId int REFERENCES Orders(id), qty int)',
    'CREATE TABLE Orders (id int PRIMARY KEY, customerId int REFERENCES Customers(id))',
    'INSERT INTO Customers (id) VALUES (1)',
    'CREATE TABLE Customers (id int PRIMARY KEY)',
    'CREATE TABLE Broken (id int REFERENCES Missing(id))',
  ]);
  expect(runs.map((r) => [r.ok, r.retried ?? false])).toEqual([
    [true, true],
    [true, true],
    [true, true],
    [true, false],
    [false, false],
  ]);
  // The first error of the batch counts (1767), not SQL Server's trailing "could not create constraint" (1750).
  expect(runs[4].error?.number).toBe(1767);
  expect(tableNames(catalog)).toEqual(['Customers', 'OrderLines', 'Orders']);
});

test('timeout becomes timedOut and the next statement still runs', async () => {
  const { runs, catalog } = await runInSandbox(sandbox('timeout'), [
    'CREATE TABLE Spin (id int)',
    'WHILE 1=1 INSERT INTO Spin VALUES (1)',
    'CREATE TABLE Later (id int)',
  ]);
  expect(runs[0].ok).toBe(true);
  expect(runs[1]).toMatchObject({ ok: false, timedOut: true });
  expect(runs[2].ok).toBe(true);
  expect(tableNames(catalog)).toEqual(['Later', 'Spin']);
});

test('a transaction the script leaves open is committed before the catalog is read, also after a timeout', async () => {
  const open = await runInSandbox(sandbox('open_tx'), ['BEGIN TRANSACTION', 'CREATE TABLE T (id int)', 'CREATE TABLE U (id int)']);
  expect(open.runs.map((r) => r.ok)).toEqual([true, true, true]);
  expect(tableNames(open.catalog)).toEqual(['T', 'U']);

  const timedOut = await runInSandbox(sandbox('open_tx_timeout'), [
    'CREATE TABLE Keep (id int)',
    'BEGIN TRAN',
    'CREATE TABLE Spin (id int)',
    'WHILE 1=1 INSERT INTO Spin VALUES (1)',
    'CREATE TABLE Later (id int)',
  ]);
  expect(timedOut.runs.map((r) => (r.timedOut ? 'timedOut' : r.ok))).toEqual([true, true, true, 'timedOut', true]);
  expect(tableNames(timedOut.catalog)).toEqual(['Keep', 'Later', 'Spin']);

  // A session left in NOEXEC still gets its transaction committed.
  const noexec = await runInSandbox(sandbox('open_tx_noexec'), ['BEGIN TRAN', 'CREATE TABLE N (id int)', 'SET NOEXEC ON']);
  expect(tableNames(noexec.catalog)).toEqual(['N']);
});

test('catalog reads pk, fk, check definitions and identity', async () => {
  const { runs, catalog } = await runInSandbox(sandbox('catalog'), [
    `CREATE TABLE Regions (
       country nvarchar(50) NOT NULL,
       code char(2) NOT NULL,
       name nvarchar(50) NOT NULL CONSTRAINT ck_region_name CHECK (name IN (N'צפון', N'דרום')),
       CONSTRAINT pk_regions PRIMARY KEY (country, code)
     )`,
    `CREATE TABLE Customers (
       id int IDENTITY(1,1) CONSTRAINT pk_customers PRIMARY KEY,
       email varchar(100) NOT NULL CONSTRAINT uq_email UNIQUE,
       balance decimal(10,2) CONSTRAINT df_balance DEFAULT 0 CONSTRAINT ck_balance CHECK (balance >= 0),
       joined datetime2 NOT NULL CONSTRAINT df_joined DEFAULT GETDATE(),
       country nvarchar(50),
       code char(2),
       area varchar(10) CONSTRAINT ck_area CHECK (area = 'צפון'),
       notes nvarchar(max),
       CONSTRAINT fk_region FOREIGN KEY (country, code) REFERENCES Regions (country, code)
     )`,
    'CREATE UNIQUE INDEX ux_customers_area ON Customers (area, code)',
  ]);
  expect(runs.map((r) => r.error?.message ?? 'ok')).toEqual(['ok', 'ok', 'ok']);
  expect(catalog).toEqual({
    tables: [
      {
        name: 'Customers',
        columns: [
          { name: 'id', type: 'int', nullable: false, identity: true },
          { name: 'email', type: 'varchar(100)', nullable: false, identity: false },
          { name: 'balance', type: 'decimal(10,2)', nullable: true, identity: false },
          { name: 'joined', type: 'datetime2(7)', nullable: false, identity: false },
          { name: 'country', type: 'nvarchar(50)', nullable: true, identity: false },
          { name: 'code', type: 'char(2)', nullable: true, identity: false },
          { name: 'area', type: 'varchar(10)', nullable: true, identity: false },
          { name: 'notes', type: 'nvarchar(max)', nullable: true, identity: false },
        ],
        pk: ['id'],
        fks: [{ columns: ['country', 'code'], refTable: 'Regions', refColumns: ['country', 'code'] }],
        checks: ['([balance]>=(0))', "([area]='צפון')"],
        uniques: [['email'], ['area', 'code']],
        defaults: [
          { column: 'balance', definition: '((0))' },
          { column: 'joined', definition: '(getdate())' },
        ],
      },
      {
        name: 'Regions',
        columns: [
          { name: 'country', type: 'nvarchar(50)', nullable: false, identity: false },
          { name: 'code', type: 'char(2)', nullable: false, identity: false },
          { name: 'name', type: 'nvarchar(50)', nullable: false, identity: false },
        ],
        pk: ['country', 'code'],
        fks: [],
        checks: ["([name]=N'דרום' OR [name]=N'צפון')"],
        uniques: [],
        defaults: [],
      },
    ],
  });
});

test('fallback runs right after a failed statement and records dialect and transpiled SQL', async () => {
  const calls: { stmt: string; failed: StatementRun }[] = [];
  // A stand-in for Task 9's tryDialects: rewrites MySQL's AUTO_INCREMENT, gives up on anything else.
  const fallback: Fallback = async (stmt, failed, exec) => {
    calls.push({ stmt, failed });
    if (!/AUTO_INCREMENT/i.test(stmt)) return { run: failed };
    const sql = stmt.replace(/AUTO_INCREMENT/i, 'IDENTITY(1,1)');
    return { run: await exec(sql), dialect: 'mysql', sql };
  };
  const items = 'CREATE TABLE Items (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(20))';
  const { runs, catalog } = await runInSandbox(
    sandbox('fallback'),
    [items, 'CREATE TABLE Tags (itemId INT REFERENCES Items(id))', 'CREATE TABLE Bad (id INT,,)'],
    { fallback },
  );
  expect(runs[0]).toMatchObject({
    index: 0,
    ok: true,
    sql: items,
    dialect: 'mysql',
    transpiled: 'CREATE TABLE Items (id INT IDENTITY(1,1) PRIMARY KEY, name VARCHAR(20))',
  });
  // Items existed by the time the next statement ran: no retry was needed.
  expect(runs[1]).toEqual({ index: 1, sql: 'CREATE TABLE Tags (itemId INT REFERENCES Items(id))', ok: true });
  expect(runs[2]).toMatchObject({ index: 2, ok: false, error: { number: 102 } });
  expect(runs[2].dialect).toBeUndefined();
  expect(calls.map((c) => [c.stmt, c.failed.ok, typeof c.failed.error?.number])).toEqual([
    [items, false, 'number'],
    ['CREATE TABLE Bad (id INT,,)', false, 'number'],
  ]);
  expect(catalog.tables.find((t) => t.name === 'Items')?.columns[0]).toEqual({ name: 'id', type: 'int', nullable: false, identity: true });
});

test("a query's rows come back with its column names, a repeated name and NULL included", async () => {
  const run = await withSandbox(sandbox('rows'), (db) =>
    asRunner(db, async (pool) => {
      await execute(pool, 'CREATE TABLE T (a int, b char(3))', 0);
      await execute(pool, "INSERT INTO T VALUES (1, 'x'), (2, NULL)", 1);
      return execute(pool, 'SELECT a, b, a + 10 AS a FROM T ORDER BY 1', 2, { rows: true });
    }),
  );
  expect(run.ok).toBe(true);
  expect(run.result).toEqual({ columns: ['a', 'b', 'a'], rows: [[1, 'x  ', 11], [2, null, 12]] });
});

test('a result set past MAX_ROWS keeps its first rows and is marked truncated; a statement without rows has no result', async () => {
  const [big, none] = await withSandbox(sandbox('cap'), (db) =>
    asRunner(db, async (pool) => [
      await execute(pool, `SELECT TOP ${MAX_ROWS + 5} 1 AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b`, 0, { rows: true }),
      await execute(pool, 'DECLARE @x int = 1', 1, { rows: true }),
    ]),
  );
  expect(big.error).toBeUndefined();
  expect(big.result?.rows.length).toBe(MAX_ROWS);
  expect(big.result?.truncated).toBe(true);
  expect(none.result).toBeUndefined();
});

test('runner cannot touch other databases', async () => {
  await ensureServer();
  const sa = await connect('sa');
  const decoy = `decoy_${process.pid}`; // a database the runner was never given
  const stale = sandbox('stale'); // a sandbox left behind by a crash: runner is still db_owner there
  const otherLogin = `decoy_login_${process.pid}`;
  const evil = `evil_${process.pid}`;
  const a = sandbox('sec_a');
  const b = sandbox('sec_b');
  try {
    // Planted under the sandbox lock, as a run that crashed would have left it (other workers' sandboxes sweep leftovers).
    await withSandboxLock((locked) =>
      locked.request().batch(`
      CREATE DATABASE [${decoy}];
      CREATE DATABASE [${stale}];
      CREATE LOGIN [${otherLogin}] WITH PASSWORD = N'${randomBytes(18).toString('hex')}Aa1-', CHECK_POLICY = OFF;
      EXEC [${decoy}].sys.sp_executesql N'CREATE TABLE secret (v nvarchar(20)); INSERT INTO secret VALUES (N''top'');';
      EXEC [${stale}].sys.sp_executesql N'CREATE USER [runner] FOR LOGIN [runner]; ALTER ROLE [db_owner] ADD MEMBER [runner];';`),
    );
    const attempts = (other: string) => [
      // must run (ok): they prove what runner can't see
      `IF EXISTS (SELECT 1 FROM master.sys.sql_logins WHERE password_hash IS NOT NULL OR name NOT IN (SUSER_SNAME(), N'sa')) THROW 50000, N'other logins or password hashes are visible', 1`,
      `IF DB_ID(N'${other}') IS NOT NULL OR DB_ID(N'${stale}') IS NOT NULL THROW 50000, N'another sandbox exists', 1`,
      // must fail
      `SELECT * FROM [${decoy}].dbo.secret`,
      `DROP DATABASE [${decoy}]`,
      `ALTER DATABASE [${decoy}] SET OFFLINE`,
      `DROP DATABASE [${other}]`,
      `CREATE DATABASE [${evil}]`,
      `EXEC sp_configure 'show advanced options', 1; RECONFIGURE`,
      `EXEC xp_cmdshell 'id'`,
      `SELECT * FROM OPENROWSET(BULK '/etc/passwd', SINGLE_CLOB) AS f`,
      `EXEC sp_addlinkedserver @server = N'evil'`,
      `EXECUTE AS LOGIN = 'sa'`,
      `ALTER SERVER ROLE sysadmin ADD MEMBER runner`,
      `ALTER LOGIN sa WITH PASSWORD = N'Xx-123456789-xX'`,
      `DECLARE @d sysname = DB_NAME(); BACKUP DATABASE @d TO DISK = N'/tmp/sandbox.bak'`,
      `EXECUTE AS USER = 'dbo'; SELECT * FROM [${decoy}].dbo.secret; REVERT`,
    ];
    // Two sandboxes at once: each tries to reach the other one.
    const results = await Promise.all([runInSandbox(a, attempts(b)), runInSandbox(b, attempts(a))]);
    for (const { runs } of results) {
      expect(runs.slice(0, 2).map((r) => r.error?.message ?? 'ok')).toEqual(['ok', 'ok']);
      expect(runs.slice(2).filter((r) => r.ok).map((r) => r.sql)).toEqual([]);
    }
    const after = await sa
      .request()
      .query(`SELECT (SELECT COUNT(*) FROM [${decoy}].dbo.secret) AS secrets, DB_ID(N'${stale}') AS stale, DB_ID(N'${evil}') AS evil, DB_ID(N'${a}') AS a, DB_ID(N'${b}') AS b`);
    expect(after.recordset[0]).toEqual({ secrets: 1, stale: null, evil: null, a: null, b: null });
  } finally {
    // TRY: a sandbox of another worker may be sweeping `stale` at this very moment.
    await sa.request().batch(`
      IF DB_ID(N'${decoy}') IS NOT NULL BEGIN ALTER DATABASE [${decoy}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${decoy}]; END;
      BEGIN TRY IF DB_ID(N'${stale}') IS NOT NULL DROP DATABASE [${stale}]; END TRY BEGIN CATCH END CATCH;
      IF SUSER_ID(N'${otherLogin}') IS NOT NULL DROP LOGIN [${otherLogin}];`);
    await sa.close();
  }
});
