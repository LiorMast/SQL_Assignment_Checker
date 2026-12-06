import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type TestInfo } from '@playwright/test';
import type { Extract, SqlSource } from '../../grader/ai/extract';
import { gradeOf } from '../../grader/grade';
import { Grader } from '../../grader/grader';
import { ROOT } from '../../grader/paths';
import type { StudentResult, Submission } from '../../grader/types';
import { checkDdl, mapTables, type DdlRun } from './ddl-checks';
import type { DdlRunFile } from './pipeline';
import { model } from './reference/model';

// The DDL cases need the SQL Server container (`npm run db:up`) and .venv with sqlglot.
const SCHEMA = fs.readFileSync(path.join(__dirname, 'reference', 'schema.sql'), 'utf8');
const fixture = (name: string) => fs.readFileSync(path.join(ROOT, 'fixtures', 'ddl', name), 'utf8');

/** One `create table <name>(…)` statement of schema.sql (statements there are separated by blank lines). */
const statement = (table: string) => SCHEMA.split('\n\n').find((s) => new RegExp(`^create table ${table}\\s*\\(`).test(s))!;

/** schema.sql with each `from` replaced by `to`; a `from` that isn't there once exactly fails the test. */
function mutate(...edits: [string, string][]): string {
  let sql = SCHEMA;
  for (const [from, to] of edits) {
    expect(sql.split(from).length - 1, `"${from}" in schema.sql`).toBe(1);
    sql = sql.replace(from, to);
  }
  return sql;
}

/** Synthetic extract.json whose DDL answer is `sql`. */
const extractFor = (sql: string, sqlSource: SqlSource, over: Partial<Extract> = {}): Extract => ({
  submitters: [],
  approval: { found: false },
  sections: [{ kind: 'ddl', pages: [5] }],
  constraintsListed: 4,
  answers: [{ key: 'ddl', sql, page: 5 }],
  ai: true,
  verified: { ddl: sqlSource === 'ai' },
  sqlSource: { ddl: sqlSource },
  ...over,
});

/** pipelines.ex1.runSql on `sql` in a child process (DATA_ROOT is fixed at import time) against a temp data root; returns ddl-run.json. */
function runSql(label: string, sql: string, sqlSource: SqlSource = 'ai'): DdlRunFile {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ex1-ddl-'));
  try {
    const id = `t${process.pid}_${label}`;
    const dir = path.join(tmp, '.work', 'ex1', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'extract.json'), JSON.stringify(extractFor(sql, sqlSource)));
    const code = `require(${JSON.stringify(path.join(ROOT, 'exercises', 'pipelines.ts'))}).pipelines.ex1.runSql({ id: '${id}', source: '${id}' }).catch((e) => { console.error(e); process.exit(1); })`;
    execFileSync(process.execPath, ['--import', 'tsx', '-e', code], { env: { ...process.env, GRADER_DATA_ROOT: tmp }, encoding: 'utf8' });
    return JSON.parse(fs.readFileSync(path.join(dir, 'ddl-run.json'), 'utf8'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function check(info: TestInfo, run: DdlRun): StudentResult {
  const g = new Grader(info, { softAssert: false });
  checkDdl(run, model, g);
  return g.result({ id: 'x', source: 'x' });
}
const keys = (r: StudentResult) => r.flags.map((f) => f.key).sort();
const allRan = (run: DdlRun) => expect(run.statements.filter((s) => !s.ok).map((s) => s.error?.message ?? 'timed out')).toEqual([]);

test.describe('DDL checks on schema.sql and its mutations', () => {
  test('reference → []', async ({}, info) => {
    const run = runSql('ref', SCHEMA);
    allRan(run);
    expect(run.statements).toHaveLength(15);
    const r = check(info, run);
    expect(keys(r)).toEqual([]);
    expect(r.review).toEqual([]);
  });

  test('PK removed from tblRoad → NO_PK', async ({}, info) => {
    const run = runSql('nopk', mutate(['roadNo int primary key,', 'roadNo int not null unique,']));
    allRan(run);
    expect(keys(check(info, run))).toEqual(['NO_PK']);
  });

  test('severity check removed → MISSING_CHECK', async ({}, info) => {
    const run = runSql('severity', mutate(['severityGrade tinyint check(severityGrade between 1 and 5),', 'severityGrade tinyint,']));
    expect(keys(check(info, run))).toEqual(['MISSING_CHECK']);
  });

  test('three name columns as nvarchar(max) → INEFFICIENT_TYPES ×3', async ({}, info) => {
    const run = runSql(
      'types',
      mutate(
        ['firstName varchar(30) not null', 'firstName nvarchar(max) not null'],
        ['lastName varchar(30) not null', 'lastName nvarchar(max) not null'],
        ['roadName varchar(30) not null', 'roadName nvarchar(max) not null'],
      ),
    );
    const r = check(info, run);
    expect(keys(r)).toEqual(['INEFFICIENT_TYPES']);
    expect(r.flags[0].points).toBe(3);
  });

  test('FK Vehicle→Fleet removed → MISSING_FK', async ({}, info) => {
    const run = runSql('fk', mutate(['fleeNo smallint not null foreign key references tblVehicleFleet(fleetNo) on update cascade,', 'fleeNo smallint not null,']));
    expect(keys(check(info, run))).toEqual(['MISSING_FK']);
  });

  test('IDENTITY removed from trip → NO_IDENTITY', async ({}, info) => {
    const run = runSql('identity', mutate(['tripNo int identity (1,1) primary key', 'tripNo int primary key']));
    expect(keys(check(info, run))).toEqual(['NO_IDENTITY']);
  });

  test('tblVehicleFleet created last → DDL_TABLE_ORDER', async ({}, info) => {
    const fleet = statement('tblVehicleFleet');
    const run = runSql('order', `${mutate([fleet, ''])}\n\n${fleet}\n`);
    allRan(run);
    expect(run.statements.some((s) => s.retried)).toBe(true);
    expect(keys(check(info, run))).toEqual(['DDL_TABLE_ORDER']);
  });

  test('tblSensor removed → MISSING_TABLE (its relationship is not a MISSING_FK)', async ({}, info) => {
    const run = runSql('nosensor', mutate([statement('tblSensor'), '']));
    const r = check(info, run);
    expect(keys(r)).toEqual(['MISSING_TABLE']);
    expect(r.flags[0].detail).toBe('חיישן');
  });

  test('MySQL version (backticks, AUTO_INCREMENT, ENUM district) → OTHER_DIALECT, grade 100', async ({}, info) => {
    const run = runSql('mysql', fixture('ex1-mysql.sql'));
    allRan(run);
    expect(run.removed).toHaveLength(2);
    const r = check(info, run);
    expect(keys(r)).toEqual(['OTHER_DIALECT']);
    expect(gradeOf(r)).toBe(100);
  });

  test('Postgres SERIAL version → OTHER_DIALECT', async ({}, info) => {
    const run = runSql('postgres', fixture('ex1-postgres.sql'));
    allRan(run);
    const r = check(info, run);
    expect(keys(r)).toEqual(['OTHER_DIALECT']);
    expect(gradeOf(r)).toBe(100);
  });

  test('fuel/electric merged into Vehicle (fuelType, batterySize columns) → []', async ({}, info) => {
    const run = runSql(
      'merged',
      mutate(
        [statement('tblElectricVehicle'), ''],
        [statement('tblFuelVehicle'), ''],
        [
          'manufacturerNo int foreign key references tblManufacturer(manufacturerNo) on update cascade)',
          [
            'manufacturerNo int foreign key references tblManufacturer(manufacturerNo) on update cascade,',
            "fuelType char(2) check (fuelType in('G','O8', 'O6', 'O5')),",
            'oilName varchar(20) foreign key references tblOilType(oilName),',
            'batterySize smallint check (batterySize>0),',
            'KMperBattary smallint check (KMperBattary>0))',
          ].join('\n'),
        ],
      ),
    );
    allRan(run);
    expect(keys(check(info, run))).toEqual([]);
  });

  // A missing comma inside tblSensor: the statement fails and the table is not created.
  const BROKEN_COMMA: [string, string] = ['licensePlate char(8) foreign key references tblVehicle (licensePlate),\ninstallationDate', 'licensePlate char(8) foreign key references tblVehicle (licensePlate)\ninstallationDate'];
  const broken = () => mutate(BROKEN_COMMA);
  const classifyFailed = (run: DdlRun, cause: 'student-error') => Object.fromEntries(run.statements.filter((s) => !s.ok).map((s) => [s.index, cause]));

  test('a broken statement classified student-error → DDL_ERRORS (the table it failed to create costs nothing more)', async ({}, info) => {
    const run = runSql('broken', broken());
    expect(run.statements.filter((s) => !s.ok)).toHaveLength(1);
    const r = check(info, { ...run, classification: classifyFailed(run, 'student-error') });
    expect(keys(r)).toEqual(['DDL_ERRORS']);
    expect(r.flags[0].detail).toContain('tblSensor');
  });

  test('the same, unclassified → [] + review', async ({}, info) => {
    const run = runSql('unclassified', broken());
    const r = check(info, run);
    expect(keys(r)).toEqual([]);
    expect(r.review.join('\n')).toContain('tblSensor');
  });

  test('sqlSource ocr with a failure → OCR_SOURCE + review, even when classified student-error', async ({}, info) => {
    const run = runSql('ocr', broken(), 'ocr');
    expect(run.sqlSource).toBe('ocr');
    const r = check(info, { ...run, classification: classifyFailed(run, 'student-error') });
    expect(keys(r)).toEqual(['OCR_SOURCE']);
    expect(r.review.length).toBeGreaterThan(0);
  });

  test('lookup table + FK instead of the district CHECK → []', async ({}, info) => {
    const run = runSql(
      'lookup',
      mutate(
        ['create table tblVehicleFleet(', 'create table tblDistrict(\ndistrictCode char(1) primary key)\n\ncreate table tblVehicleFleet('],
        ["district char(1) not null check (district in ('N', 'H', 'T', 'C', 'J', 'S', 'Y'))", 'district char(1) not null foreign key references tblDistrict(districtCode)'],
      ),
    );
    allRan(run);
    expect(keys(check(info, run))).toEqual([]);
  });

  test('severity as > 0 and < 6 counts as the 1–5 range → []', async ({}, info) => {
    const run = runSql('range', mutate(['check(severityGrade between 1 and 5)', 'check(severityGrade > 0 and severityGrade < 6)']));
    expect(keys(check(info, run))).toEqual([]);
  });

  test('a road-type CHECK with codes outside the lists → review, not MISSING_CHECK', async ({}, info) => {
    const run = runSql('codes', mutate(["check (roadType in('C', 'M', 'D', 'L'))", "check (roadType in('H', 'N', 'R', 'L'))"]));
    const r = check(info, run);
    expect(keys(r)).toEqual([]);
    expect(r.review.join('\n')).toContain('tblRoad – סוג כביש');
  });

  test('ISA as subtype tables only (no Vehicle table) → []', async ({}, info) => {
    const vehicleColumns = [
      'manufactureYear smallint check (manufactureYear>1950),',
      "licenseType char(1) check (licenseType in('A', 'B', 'C', 'D')),",
      'fleeNo smallint not null foreign key references tblVehicleFleet(fleetNo),',
      'manufacturerNo int foreign key references tblManufacturer(manufacturerNo),',
    ].join('\n');
    const run = runSql(
      'isa',
      mutate(
        [statement('tblVehicle'), ''],
        [statement('tblElectricVehicle'), `create table tblElectricVehicle (\nlicensePlate char(8) primary key,\n${vehicleColumns}\nbatterySize smallint check (batterySize>0))`],
        [
          statement('tblFuelVehicle'),
          `create table tblFuelVehicle (\nlicensePlate char(8) primary key,\n${vehicleColumns}\nfuelType char(2) check (fuelType in('G','O8', 'O6', 'O5')),\noilName varchar(20) foreign key references tblOilType(oilName))`,
        ],
        ['licensePlate char(8) foreign key references tblVehicle (licensePlate),\ninstallationDate', 'licensePlate char(8),\ninstallationDate'],
        ['licensePlate char(8) foreign key references tblVehicle (licensePlate) on delete cascade on update cascade,\nID char(9)', 'licensePlate char(8),\nID char(9)'],
      ),
    );
    allRan(run);
    expect(keys(check(info, run))).toEqual([]);
  });

  test('a table name no alias knows: review without an AI map, mapped with one, MISSING_TABLE when the map leaves it out', async ({}, info) => {
    const run = runSql('renamed', mutate(['create table tblSensor(', 'create table tblDevice(']));
    allRan(run);
    const without = check(info, run);
    expect(keys(without)).toEqual([]);
    expect(without.review.join('\n')).toContain('tblDevice');
    expect(keys(check(info, { ...run, tableMap: { Sensor: 'tblDevice' } }))).toEqual([]);
    expect(keys(check(info, { ...run, tableMap: {} }))).toEqual(['MISSING_TABLE']);
  });

  test('a failed CREATE TABLE under a name only the AI map knows → DDL_ERRORS, no missing-table review', async ({}, info) => {
    const run = runSql('renamedbroken', mutate(['create table tblSensor(', 'create table tblDevice('], BROKEN_COMMA));
    const r = check(info, { ...run, classification: classifyFailed(run, 'student-error'), tableMap: { Sensor: 'tblDevice' } });
    expect(keys(r)).toEqual(['DDL_ERRORS']);
    expect(r.review.join('\n')).not.toContain('לא נמצאו טבלאות');
  });

  test('surrogate key on the assignment, referenced by the trip → []', async ({}, info) => {
    const run = runSql(
      'surrogate',
      mutate(
        ['primary key (licensePlate, ID))', 'assignmentNo int identity (1,1) primary key,\nunique (licensePlate, ID))'],
        ['foreign key (licensePlate, ID) references tblAssociateTo(licensePlate, ID))', 'assignmentNo int foreign key references tblAssociateTo(assignmentNo))'],
      ),
    );
    allRan(run);
    expect(keys(check(info, run))).toEqual([]);
  });

  test('enum and range on columns the patterns miss: a CHECK on the table with the values / bounds counts → []', async ({}, info) => {
    const run = runSql(
      'renamedcols',
      mutate(
        ['severityGrade tinyint check(severityGrade between 1 and 5),', 'grade tinyint check(grade between 1 and 5),'],
        ["district char(1) not null check (district in ('N', 'H', 'T', 'C', 'J', 'S', 'Y'))", "zone char(1) not null check (zone in ('N', 'H', 'T', 'C', 'J', 'S', 'Y'))"],
      ),
    );
    allRan(run);
    expect(keys(check(info, run))).toEqual([]);
  });

  test('a column the pattern misses and no CHECK with the bounds → review naming the rule, not MISSING_CHECK', async ({}, info) => {
    const run = runSql('renamednocheck', mutate(['severityGrade tinyint check(severityGrade between 1 and 5),', 'grade tinyint,']));
    allRan(run);
    const r = check(info, run);
    expect(keys(r)).toEqual([]);
    expect(r.review.join('\n')).toContain('ציון חומרה');
  });

  test('bigint keys (PK, identity, FK) are not inefficient; a bigint seat count is', async ({}, info) => {
    const run = runSql(
      'bigintkeys',
      mutate(
        ['manufacturerNo int primary key,', 'manufacturerNum bigint primary key,'],
        ['manufacturerNo int foreign key references tblManufacturer(manufacturerNo) on update cascade)', 'manufacturerNum bigint foreign key references tblManufacturer(manufacturerNum) on update cascade)'],
        ['eventNo bigint primary key,', 'eventNum bigint identity (1,1) primary key,'],
        ['noOfSeats tinyint check (noOfSeats>0),', 'noOfSeats bigint check (noOfSeats>0),'],
      ),
    );
    allRan(run);
    const r = check(info, run);
    expect(keys(r)).toEqual(['INEFFICIENT_TYPES']);
    expect(r.flags[0].detail).toBe('tblVehicle.noOfSeats bigint');
  });
});

test('OCR text with no statements → OCR_SOURCE + review, not MISSING_DDL', ({}, info) => {
  const r = check(info, { statements: [], catalog: { tables: [] }, sqlSource: 'ocr' });
  expect(keys(r)).toEqual(['OCR_SOURCE']);
  expect(r.review).toHaveLength(1);
});

test('mapTables: names after normalising (tbl, t_, _, plural, Hebrew), then the AI map for the rest', () => {
  const table = (name: string) => ({ name, columns: [], fks: [], checks: [], uniques: [], defaults: [] });
  const catalog = { tables: ['tblVehicles', 'T_Trip', 'trip_in_section', 'נהג', 'Drives', 'Mystery', 'Mystery2'].map(table) };
  const map = mapTables(catalog, model, { Trip: 'Drives', Event: 'mystery', Sensor: 'tblVehicles' });
  expect(Object.fromEntries([...map].map(([e, t]) => [e, t.name]))).toEqual({
    Vehicle: 'tblVehicles',
    Trip: 'T_Trip',
    TripInSection: 'trip_in_section',
    Driver: 'נהג',
    Event: 'Mystery',
  });
});

test.describe('gradeEx1', () => {
  test.describe.configure({ mode: 'serial' });

  const SUBMISSIONS: Record<string, { files?: string[]; extract?: Partial<Extract>; ddlRun?: Partial<DdlRunFile>; review?: object }> = {
    // Nothing ran: no extract.json, no ddl-run.json.
    nothing: {},
    // No DDL found by the AI, two constraints listed; the extract's own review reason is passed on.
    noddl: { extract: { constraintsListed: 2, answers: [], sqlSource: {}, reviews: ['הערת חילוץ'] }, ddlRun: {} },
    // No DDL found and no AI: maybe an image, so not MISSING_DDL.
    noai: { extract: { ai: false, constraintsListed: 0, answers: [], sqlSource: {} }, ddlRun: {} },
    // SQL Server was down.
    down: { extract: {}, ddlRun: { error: 'SQL Server is not reachable', reviews: ['הרצת ה-DDL נכשלה'] } },
    // One failed statement, classified by review.json.
    failed: {
      extract: {},
      ddlRun: { statements: [{ index: 0, sql: 'create table x (a int,, b int)', ok: false, error: { number: 102, message: "Incorrect syntax near ','." } }] },
      review: { classification: { 0: 'student-error' } },
    },
    // No DDL found, but the submission holds a .sql file the extract did not use.
    sqlfile: { files: ['files/schema.sql'], extract: { answers: [], sqlSource: {} }, ddlRun: {} },
  };

  let results: Map<string, StudentResult>;
  test.beforeAll(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ex1-grade-'));
    const work = path.join(root, '.work', 'ex1');
    const write = (id: string, file: string, data: object) => {
      fs.mkdirSync(path.join(work, id), { recursive: true });
      fs.writeFileSync(path.join(work, id, file), JSON.stringify(data));
    };
    for (const [id, s] of Object.entries(SUBMISSIONS)) {
      if (s.extract) write(id, 'extract.json', extractFor('', 'ai', s.extract));
      if (s.ddlRun) write(id, 'ddl-run.json', { statements: [], catalog: { tables: [] }, removed: [], ...s.ddlRun });
      if (s.review) write(id, 'review.json', s.review);
    }
    const manifest: Submission[] = Object.entries(SUBMISSIONS).map(([id, s]) => ({
      id,
      source: id,
      ...(s.files && { files: s.files }),
      members: [{ participantId: `p_${id}`, name: 'Test Student', matched: true }],
    }));
    fs.writeFileSync(path.join(work, 'manifest.json'), JSON.stringify(manifest));
    const run = spawnSync('npx', ['playwright', 'test', '--project=ex1'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GRADER_DATA_ROOT: root, GRADER_EXERCISE: 'ex1' } });
    expect(run.stdout, run.stderr).toContain(`Grading ex1: ${manifest.length} submission(s)`);
    const all = JSON.parse(fs.readFileSync(path.join(root, 'results', 'ex1', 'results.json'), 'utf8')) as StudentResult[];
    results = new Map(all.map((r) => [r.id, r]));
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('missing extract.json and ddl-run.json → reviews only', () => {
    const r = results.get('nothing')!;
    expect(r.flags).toEqual([]);
    expect(r.graded).toBe(true);
    expect(r.review).toHaveLength(2);
  });

  test('no DDL with the AI extract → MISSING_DDL, and FEW_CONSTRAINTS ×2', () => {
    const r = results.get('noddl')!;
    expect(keys(r)).toEqual(['FEW_CONSTRAINTS', 'MISSING_DDL']);
    expect(r.flags.find((f) => f.key === 'FEW_CONSTRAINTS')!.points).toBe(6);
    expect(r.review).toContain('הערת חילוץ');
  });

  test('no DDL and no AI → reviews, not MISSING_DDL or FEW_CONSTRAINTS', () => {
    const r = results.get('noai')!;
    expect(r.flags).toEqual([]);
    expect(r.review).toHaveLength(2);
  });

  test('a sandbox failure → its review, no deduction', () => {
    const r = results.get('down')!;
    expect(r.flags).toEqual([]);
    expect(r.review).toEqual(['הרצת ה-DDL נכשלה']);
  });

  test('review.json classification reaches the DDL checks', () => {
    expect(keys(results.get('failed')!)).toEqual(['DDL_ERRORS']);
  });

  test('no DDL but an unused .sql file → review naming it, not MISSING_DDL', () => {
    const r = results.get('sqlfile')!;
    expect(r.flags).toEqual([]);
    expect(r.review.join('\n')).toContain('files/schema.sql');
  });
});
