import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type TestInfo } from '@playwright/test';
import type { Extract, SqlSource } from '../../grader/ai/extract';
import { unverifiedStatements } from '../../grader/ai/verbatim';
import type { FakeResponse } from '../../grader/ai/fake-claude';
import type { FailureCause } from '../../grader/ai/review';
import { applyEdits, type GradeEdits } from '../../grader/edits';
import { sha256 } from '../../grader/files';
import { gradeOf } from '../../grader/grade';
import { Grader } from '../../grader/grader';
import { ROOT } from '../../grader/paths';
import { splitStatements } from '../../grader/sql/split';
import type { StudentResult, Submission } from '../../grader/types';
import { exercises } from '../registry';
import { C } from './comments';
import { checkDdl, mapTables, type DdlRun } from './ddl-checks';
import { AI_REVIEW_OUTDATED, AI_REVIEW_UNAVAILABLE } from './exercise';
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

// A missing comma inside tblSensor: the statement fails and the table is not created.
const BROKEN_COMMA: [string, string] = ['licensePlate char(8) foreign key references tblVehicle (licensePlate),\ninstallationDate', 'licensePlate char(8) foreign key references tblVehicle (licensePlate)\ninstallationDate'];
const broken = () => mutate(BROKEN_COMMA);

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
function runSql(label: string, sql: string, sqlSource: SqlSource = 'ai', over: Partial<Extract> = {}): DdlRunFile {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ex1-ddl-'));
  try {
    const id = `t${process.pid}_${label}`;
    const dir = path.join(tmp, '.work', 'ex1', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'extract.json'), JSON.stringify(extractFor(sql, sqlSource, over)));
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

  test('the AI moved a statement: it is unverified, and the retry it causes is a review, not DDL_TABLE_ORDER', async ({}, info) => {
    const fleet = statement('tblVehicleFleet');
    const copy = `${mutate([fleet, ''])}\n\n${fleet}\n`;
    const { statements } = splitStatements(copy);
    // The student's PDF has the reference order.
    const unverified = unverifiedStatements(statements, SCHEMA);
    expect(unverified).toEqual([statements.length - 1]);
    const run = runSql('moved', copy, 'ai', { verified: { ddl: false }, unverified: { ddl: unverified } });
    allRan(run);
    expect(run.statements.some((s) => s.retried)).toBe(true);
    const r = check(info, run);
    expect(keys(r)).toEqual([]);
    expect(r.review.join('\n')).toContain('סדר הטבלאות');
  });

  test('a table created by an unverified statement is not checked: a missing CHECK there is a review, not MISSING_CHECK', async ({}, info) => {
    const sql = mutate(['severityGrade tinyint check(severityGrade between 1 and 5),', 'severityGrade tinyint,']);
    const index = splitStatements(sql).statements.findIndex((s) => s.includes('severityGrade tinyint,'));
    const run = runSql('severity-unverified', sql, 'ai', { verified: { ddl: false }, unverified: { ddl: [index] } });
    const r = check(info, run);
    expect(keys(r)).toEqual([]);
    const [table] = run.catalog.tables.filter((t) => t.columns.some((c) => c.name === 'severityGrade')).map((t) => t.name);
    expect(r.review.join('\n')).toMatch(new RegExp(`לא נמצאה מילה במילה.*${table}`));
  });

  test('an unverified table that lacks a PK: the finding is a hint in its review reason, no NO_PK, the grade unchanged', async ({}, info) => {
    const sql = mutate(['roadNo int primary key,', 'roadNo int not null unique,']);
    const index = splitStatements(sql).statements.findIndex((s) => /create table tblRoad\s*\(/.test(s));
    const run = runSql('hint', sql, 'ai', { verified: { ddl: false }, unverified: { ddl: [index] } });
    allRan(run);
    const r = check(info, run);
    expect(r.flags).toEqual([]);
    expect(gradeOf(r)).toBe(100);
    const [reason] = r.review.filter((x) => x.includes('לא נמצאה מילה במילה'));
    expect(reason.split('\n')).toEqual([
      'טבלאות שפקודה עליהן לא נמצאה מילה במילה בטקסט ה-PDF – המפתחות, האילוצים והטיפוסים שלהן לא נבדקו אוטומטית: tblRoad',
      'ממצאים אוטומטיים לבדיקה (לא נוכו):',
      `(${C.NO_PK.no}) ${C.NO_PK.text}: tblRoad`,
    ]);
  });

  test('OCR text without the AI extract drives no catalog deduction: every statement is unverified', async ({}, info) => {
    const run = runSql('ocr-noai', mutate(['roadNo int primary key,', 'roadNo int not null unique,']), 'ocr', { ai: false });
    expect(run.unverified).toEqual(run.statements.map((s) => s.index));
    const r = check(info, run);
    expect(keys(r)).toEqual(['OCR_SOURCE']);
    expect(r.review.join('\n')).toMatch(/לא נמצאה מילה במילה.*tblRoad/);
    expect(r.review.join('\n')).toContain(`(${C.NO_PK.no}) ${C.NO_PK.text}: tblRoad`);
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

  const classifyFailed = (run: DdlRun, cause: FailureCause) => Object.fromEntries(run.statements.filter((s) => !s.ok).map((s) => [s.index, { cause, note: 'חסר פסיק' }]));

  test('a broken statement classified student-error → DDL_ERRORS (the table it failed to create costs nothing more)', async ({}, info) => {
    const run = runSql('broken', broken());
    expect(run.statements.filter((s) => !s.ok)).toHaveLength(1);
    const r = check(info, { ...run, classification: classifyFailed(run, 'student-error') });
    expect(keys(r)).toEqual(['DDL_ERRORS']);
    expect(r.flags[0].detail).toContain('tblSensor');
    // The AI's note on what is wrong reaches the student.
    expect(r.flags[0].detail).toContain('חסר פסיק');
  });

  test('the same, unclassified → [] + review', async ({}, info) => {
    const run = runSql('unclassified', broken());
    const r = check(info, run);
    expect(keys(r)).toEqual([]);
    expect(r.review.join('\n')).toContain('tblSensor');
  });

  test('failed INSERT / UPDATE / DELETE / SELECT / EXEC stay in ddl-run.json but never count: no DDL_ERRORS, no review', async ({}, info) => {
    // Students add statements meant to fail, to show a constraint working; these fail for any reason at all.
    const dml = ['insert into tblNoSuch values (1);', 'update tblNoSuch set x = 1;', 'delete from tblNoSuch;', 'select * from tblNoSuch;', 'exec spNoSuch;'];
    const run = runSql('dml', [broken(), ...dml].join('\n\n'));
    const failedDml = run.statements.filter((s) => !s.ok && /NoSuch/.test(s.sql));
    expect(failedDml).toHaveLength(dml.length);
    const r = check(info, { ...run, classification: classifyFailed(run, 'student-error') });
    // Only the broken CREATE TABLE counts.
    expect(keys(r)).toEqual(['DDL_ERRORS']);
    expect(r.flags[0].detail?.split('; ')).toHaveLength(1);
    const text = [...r.flags.map((f) => f.detail ?? ''), ...r.review].join('\n');
    for (const s of failedDml) expect(text).not.toContain(`פקודה ${s.index + 1}`);
    // Nor do they stand for a table that is missing: tblSensor gone and a failed INSERT → MISSING_TABLE.
    const gone = runSql('dml-missing', [mutate([statement('tblSensor'), '']), dml[0]].join('\n\n'));
    expect(keys(check(info, { ...gone, classification: classifyFailed(gone, 'pdf-artifact'), tableMap: {} }))).toEqual(['MISSING_TABLE']);
  });

  test('a failed statement the AI copied but the PDF text does not hold → no DDL_ERRORS, review instead', async ({}, info) => {
    const sensor = splitStatements(broken()).statements.findIndex((s) => /create table tblSensor\(/.test(s));
    const run = runSql('unverified', broken(), 'ai', { verified: { ddl: false }, unverified: { ddl: [sensor] } });
    expect(run.unverified).toEqual([sensor]);
    expect(run.statements[sensor].ok).toBe(false);
    const r = check(info, { ...run, classification: classifyFailed(run, 'student-error') });
    expect(keys(r)).toEqual([]);
    expect(r.review.join('\n')).toContain(`פקודה ${sensor + 1} (tblSensor)`);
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

  test('a compare CHECK on columns the rule can\'t match goes to review, not MISSING_CHECK', async ({}, info) => {
    const run = runSql(
      'compare',
      mutate(
        ['startDate datetime not null default getdate(),\nEndDate datetime,', 'departureTime datetime not null default getdate(),\narrivalTime datetime,'],
        ['check ((startDate<EndDate) or EndDate is null)', 'check (arrivalTime > departureTime)'],
      ),
    );
    allRan(run);
    const r = check(info, run);
    expect(keys(r)).toEqual([]);
    expect(r.review.join('\n')).toMatch(/מועד התחלה לפני מועד סיום.*tblTrip/);
  });

  test('an enum CHECK written as LIKE \'[A-D]\' goes to review, not MISSING_CHECK', async ({}, info) => {
    const run = runSql('like', mutate(["licenseType char(1) check (licenseType in('A', 'B', 'C', 'D')),\ndateOfbirth", "licenseType char(1) check (licenseType like '[A-D]'),\ndateOfbirth"]));
    allRan(run);
    const r = check(info, run);
    expect(keys(r)).toEqual([]);
    expect(r.review.join('\n')).toContain('tblDriver – סוג רישיון');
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

  test('an AI map entry with a schema or brackets counts; one the check cannot match is a review, not MISSING_TABLE', async ({}, info) => {
    const run = runSql('device-map', mutate(['create table tblSensor(', 'create table tblDevice(']));
    const qualified = check(info, { ...run, tableMap: { Sensor: '[dbo].[tblDevice]' } });
    expect(keys(qualified)).toEqual([]);
    expect(qualified.review).toEqual([]);
    const typo = check(info, { ...run, tableMap: { Sensor: 'tblDevise' } });
    expect(keys(typo)).toEqual([]);
    expect(typo.review.join('\n')).toContain('Sensor → tblDevise');
    expect(typo.review.join('\n')).toMatch(/לא נמצאו טבלאות עבור: חיישן; הטבלה שה-AI מיפה/);
  });

  test('a failed CREATE TABLE under a name only the AI map knows → DDL_ERRORS, no missing-table review', async ({}, info) => {
    const run = runSql('renamedbroken', mutate(['create table tblSensor(', 'create table tblDevice('], BROKEN_COMMA));
    const r = check(info, { ...run, classification: classifyFailed(run, 'student-error'), tableMap: { Sensor: 'tblDevice' } });
    expect(keys(r)).toEqual(['DDL_ERRORS']);
    expect(r.review.join('\n')).not.toContain('לא נמצאו טבלאות');
  });

  test('a failed statement holding several CREATE TABLEs excuses all of them: one mistake, one deduction', async ({}, info) => {
    // tblElectricVehicle on tblSensor's last line: the splitter keeps both in one statement, which fails as a whole.
    const run = runSql('glued', mutate(BROKEN_COMMA, ['check (producationDate<installationDate))\n\ncreate table tblElectricVehicle (', 'check (producationDate<installationDate)) create table tblElectricVehicle (']));
    expect(run.statements.filter((s) => !s.ok)).toHaveLength(1);
    const r = check(info, { ...run, classification: classifyFailed(run, 'student-error'), tableMap: {} });
    expect(keys(r)).toEqual(['DDL_ERRORS']);
    expect(r.review.join('\n')).toContain('tblElectricVehicle');
  });

  test('a missing table next to a failure that is not the student\'s error → review; next to their own error → MISSING_TABLE', async ({}, info) => {
    // The garbled text of a failed statement may hide any table, under any name.
    const run = runSql('notours', mutate(BROKEN_COMMA, [statement('tblEvent'), '']));
    const artifact = check(info, { ...run, classification: classifyFailed(run, 'pdf-artifact'), tableMap: {} });
    expect(keys(artifact)).toEqual([]);
    expect(artifact.review.join('\n')).toContain('אירוע');
    expect(keys(check(info, { ...run, classification: classifyFailed(run, 'student-error'), tableMap: {} }))).toEqual(['DDL_ERRORS', 'MISSING_TABLE']);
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

/** review.json of an AI review that found nothing. */
const emptyReview = (over: object = {}) => ({ ai: true, suggestions: [], checklist: [], tableMap: {}, failedStatements: [], reviewNotes: [], ...over });

/** Grades the manifest under `root` with the ex1 Playwright project (as `npm run grade` does); results by submission ID. */
function gradeIn(root: string, count: number): Map<string, StudentResult> {
  const run = spawnSync('npx', ['playwright', 'test', '--project=ex1'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GRADER_DATA_ROOT: root, GRADER_EXERCISE: 'ex1' } });
  expect(run.stdout, run.stderr).toContain(`Grading ex1: ${count} submission(s)`);
  const all = JSON.parse(fs.readFileSync(path.join(root, 'results', 'ex1', 'results.json'), 'utf8')) as StudentResult[];
  return new Map(all.map((r) => [r.id, r]));
}

test.describe('gradeEx1', () => {
  test.describe.configure({ mode: 'serial' });

  // Each submission gets an AI review that found nothing unless it sets `review` (null: no review.json).
  const SUBMISSIONS: Record<string, { files?: string[]; extract?: Partial<Extract>; ddlRun?: Partial<DdlRunFile>; review?: object | null }> = {
    // Nothing ran: no extract.json, no ddl-run.json, no review.json.
    nothing: { review: null },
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
      review: emptyReview({ failedStatements: [{ index: 0, cause: 'student-error', note: 'פסיק כפול' }] }),
    },
    // The same, but review.json classified another ddl-run.json; it also says it reviewed without a reference file.
    stale: {
      extract: {},
      ddlRun: { statements: [{ index: 0, sql: 'create table x (a int,, b int)', ok: false, error: { number: 102, message: "Incorrect syntax near ','." } }] },
      review: emptyReview({
        inputs: { 'ddl-run.json': sha256('another run') },
        failedStatements: [{ index: 0, cause: 'student-error', note: 'פסיק כפול' }],
        reviews: ['סקירה בלי קובץ ייחוס'],
      }),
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
      // As reviewAll writes it: the hash of the ddl-run.json the review read, unless the case sets its own.
      const ddlRun = path.join(work, id, 'ddl-run.json');
      const inputs = fs.existsSync(ddlRun) ? { 'ddl-run.json': sha256(fs.readFileSync(ddlRun)) } : {};
      if (s.review !== null) write(id, 'review.json', { inputs, ...(s.review ?? emptyReview()) });
    }
    const manifest: Submission[] = Object.entries(SUBMISSIONS).map(([id, s]) => ({
      id,
      source: id,
      ...(s.files && { files: s.files }),
      members: [{ participantId: `p_${id}`, name: 'Test Student', matched: true }],
    }));
    fs.writeFileSync(path.join(work, 'manifest.json'), JSON.stringify(manifest));
    results = gradeIn(root, manifest.length);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('missing extract.json, ddl-run.json and review.json → reviews only', () => {
    const r = results.get('nothing')!;
    expect(r.flags).toEqual([]);
    expect(r.graded).toBe(true);
    expect(r.review).toHaveLength(3);
    expect(r.review).toContain(AI_REVIEW_UNAVAILABLE);
  });

  test('no DDL with the AI extract → MISSING_DDL, and FEW_CONSTRAINTS ×2', () => {
    const r = results.get('noddl')!;
    expect(keys(r)).toEqual(['FEW_CONSTRAINTS', 'MISSING_DDL']);
    expect(r.flags.find((f) => f.key === 'FEW_CONSTRAINTS')!.points).toBe(6);
    expect(r.review).toContain('הערת חילוץ');
    // It may rest on the AI alone (an SQL screenshot): the grader confirms it.
    expect(r.review).toContain('לא נמצא DDL בהגשה – יש לוודא שאין DDL במסמך (למשל בצילום מסך)');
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

  test('review.json failedStatements reach the DDL checks', () => {
    const r = results.get('failed')!;
    expect(keys(r)).toEqual(['DDL_ERRORS']);
    expect(r.flags[0].detail).toBe('פקודה 1 (x): פסיק כפול');
  });

  test('a review of another ddl-run.json: its classification is not used, a review reason says it is out of date', () => {
    const r = results.get('stale')!;
    expect(keys(r)).toEqual([]);
    expect(r.review).toContain(AI_REVIEW_OUTDATED);
    // The failure is then unexplained: a review, no points.
    expect(r.review.join('\n')).toContain('פקודה 1 (x)');
    // The AI review's own review reasons are passed on.
    expect(r.review).toContain('סקירה בלי קובץ ייחוס');
  });

  test('no DDL but an unused .sql file → review naming it, not MISSING_DDL', () => {
    const r = results.get('sqlfile')!;
    expect(r.flags).toEqual([]);
    expect(r.review.join('\n')).toContain('files/schema.sql');
  });
});

const FAKE_CLAUDE = path.join(ROOT, 'grader', 'ai', 'fake-claude.ts');
const req = (...p: string[]) => `require(${JSON.stringify(path.join(ROOT, ...p))})`;

/** What the fake AI extract answers: the DDL copied verbatim from page 3, the submitter, an approval to submit alone. */
const extractAnswer = (name: string, ddl: string): FakeResponse => ({
  output: {
    submitters: [{ name }],
    approval: { found: true, page: 1, quote: 'אישור להגיש לבד' },
    sections: [{ kind: 'erd', pages: [2] }, { kind: 'ddl', pages: [3] }],
    constraintsListed: 4,
    answers: [{ key: 'ddl', sql: ddl, page: 3 }],
  },
});
const reviewAnswer = (over: object = {}): FakeResponse => ({ output: { suggestions: [], checklist: [], tableMap: {}, failedStatements: [], reviewNotes: [], ...over } });
/** A suggestion with `items` places on page 2. */
const suggestion = (key: string, items = 1) => ({
  key,
  detail: `פירוט ${key}`,
  evidence: `עמ' 2: ראיה ל-${key}`,
  reason: `נימוק ${key}`,
  places: Array.from({ length: items }, (_, i) => ({ page: 2, x: 0.1 * (i + 1), y: 0.5, detail: `פריט ${i + 1}`, facts: [] })),
});

/**
 * A temp data root with Ex1 submissions as `prepare` leaves them (main.pdf, pages.json with the DDL on page 3, the
 * manifest), a roster and a fake claude. DATA_ROOT is fixed at import time, so the code under test runs in children.
 */
function pipelineRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ex1-ai-'));
  const bin = path.join(root, 'claude');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" --import "${pathToFileURL(require.resolve('tsx')).href}" "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
  const log = path.join(root, 'calls.jsonl');
  const responses: Record<string, FakeResponse> = {};
  const subs: Submission[] = [];
  const roster: string[] = [];
  const work = (...p: string[]) => path.join(root, '.work', 'ex1', ...p);
  const env = { ...process.env, GRADER_DATA_ROOT: root, GRADER_CLAUDE_BIN: bin, FAKE_CLAUDE_RESPONSES: path.join(root, 'responses.json'), FAKE_CLAUDE_LOG: log };

  /** A prepared submission whose DDL is `ddl`; the fake AI reviews it with `review`. */
  const submission = (id: string, ddl: string, review: FakeResponse, o: { noPdf?: boolean } = {}) => {
    const name = `סטודנט ${String.fromCharCode(0x5d0 + subs.length)}`;
    fs.mkdirSync(work(id), { recursive: true });
    if (!o.noPdf) fs.writeFileSync(work(id, 'main.pdf'), `%PDF-1.4 synthetic ${id}`);
    const pages = [
      { page: 1, text: `עמוד שער\n${name}`, source: 'text' },
      { page: 2, text: 'תרשים ERD', source: 'text' },
      { page: 3, text: ddl, source: 'text' },
    ];
    fs.writeFileSync(work(id, 'pages.json'), JSON.stringify(pages));
    subs.push({ id, source: 'moodle', dept: 'מחלקה', rootDir: work(id), mainPdf: 'main.pdf', files: [], uploaders: [id] });
    roster.push(`Participant ${id},${name},Submitted for grading`);
    responses[`extract:${id}`] = extractAnswer(name, ddl);
    responses[`review:${id}`] = review;
  };
  const save = () => {
    fs.writeFileSync(work('manifest.json'), JSON.stringify(subs));
    fs.writeFileSync(path.join(root, 'responses.json'), JSON.stringify(responses));
    const moodle = path.join(root, 'exercises', 'ex1', 'moodle');
    fs.mkdirSync(moodle, { recursive: true });
    fs.writeFileSync(path.join(moodle, 'מחלקה.csv'), ['Identifier,Full name,Status', ...roster].join('\n') + '\n');
  };
  const node = (code: string) => execFileSync(process.execPath, ['--import', 'tsx', '-e', `(async()=>{${code}})().catch((e)=>{console.error(e);process.exit(1)})`], { env, encoding: 'utf8' });
  /** What `npm run grade` runs after prepare: extract, members, the SQL run of each submission, the review. */
  const stages = (opts: { skipAi?: boolean } = {}) => {
    save();
    node(
      `const subs=${req('grader/manifest.ts')}.loadManifest('ex1');await ${req('grader/ai/extract.ts')}.extractAll('ex1',subs,${JSON.stringify(opts)});` +
        `const resolved=${req('grader/moodle/members.ts')}.resolveMembers('ex1',subs);` +
        `for(const s of resolved)await ${req('exercises/pipelines.ts')}.pipelines.ex1.runSql(s);` +
        `await ${req('grader/ai/review.ts')}.reviewAll('ex1',resolved,${JSON.stringify(opts)});`,
    );
  };
  const reviewAgain = () => node(`await ${req('grader/ai/review.ts')}.reviewAll('ex1',${req('grader/manifest.ts')}.loadManifest('ex1'),{});`);
  const calls = (): { event: string; task: string; sub: string; args: string[] }[] =>
    fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const starts = (task: string, sub?: string) => calls().filter((c) => c.event === 'start' && c.task === task && (!sub || c.sub === sub));
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, env, work, submission, save, stages, reviewAgain, starts, cleanup };
}

test.describe('AI review through the pipeline (fake claude)', () => {
  test.describe.configure({ mode: 'serial' });

  const SUGGESTS = '900201';
  const BAD_KEY = '900202';
  const FAILED = '900203';
  const MISSING = '900204';
  const MISSING_NO_AI = '900205';
  const BAD_MAP = '900206';
  const THROWS = '900207';

  /** The missing tblSensor next to a lookup table (tblDistrict) whose name matches no entity. */
  const missingWithLookup = () =>
    mutate(
      [statement('tblSensor'), ''],
      ['create table tblVehicleFleet(', 'create table tblDistrict(\ndistrictCode char(1) primary key)\n\ncreate table tblVehicleFleet('],
      ["district char(1) not null check (district in ('N', 'H', 'T', 'C', 'J', 'S', 'Y'))", 'district char(1) not null foreign key references tblDistrict(districtCode)'],
    );
  const sensorIndex = () => splitStatements(broken()).statements.findIndex((s) => /create table tblSensor\(/.test(s));
  /** The grader accepted all four suggestions of SUGGESTS (by comment number). */
  const accepted: GradeEdits = { version: 1, groups: { [SUGGESTS]: { suggestions: { 1: 'accepted', 2: 'accepted', 4: 'accepted', 11: 'accepted' } } } };

  let s: ReturnType<typeof pipelineRoot>;
  let results: Map<string, StudentResult>;
  test.beforeAll(() => {
    test.setTimeout(300_000);
    s = pipelineRoot();
    s.submission(
      SUGGESTS,
      SCHEMA,
      reviewAnswer({
        // The same key twice: one comment, its items added up (2 + 2 missing entities).
        suggestions: [suggestion('ERD_MISSING_ENTITY', 2), suggestion('ERD_MISSING_ENTITY', 2), suggestion('ERD_MISSING_RELATIONSHIP', 4), suggestion('ERD_ISA'), suggestion('NF_KEYS_NOT_MARKED')],
        reviewNotes: ['הערה לבודק'],
      }),
    );
    // An automatic check's key: not in the review schema's enum.
    s.submission(BAD_KEY, SCHEMA, reviewAnswer({ suggestions: [suggestion('MISSING_TABLE')] }));
    s.submission(FAILED, broken(), reviewAnswer({ failedStatements: [{ index: sensorIndex(), cause: 'student-error', note: 'חסר פסיק לפני installationDate' }] }));
    s.submission(MISSING, missingWithLookup(), reviewAnswer());
    s.submission(MISSING_NO_AI, missingWithLookup(), { error: 'fake: overloaded' });
    s.submission(BAD_MAP, mutate(['create table tblSensor(', 'create table tblDevice(']), reviewAnswer({ tableMap: { Sensor: 'tblDevice', Spaceship: 'tblVehicle', Road: 'tblNowhere' } }));
    // main.pdf is gone: the extract and the review throw for this submission only.
    s.submission(THROWS, SCHEMA, reviewAnswer(), { noPdf: true });
    s.stages();
    const edits = path.join(s.root, 'manual-submissions', 'ex1', 'grade-edits.json');
    fs.mkdirSync(path.dirname(edits), { recursive: true });
    fs.writeFileSync(edits, JSON.stringify(accepted));
    results = gradeIn(s.root, 7);
  });
  test.afterAll(() => s?.cleanup());

  test('AI suggestions arrive pending and do not change the grade', () => {
    const r = results.get(SUGGESTS)!;
    expect(r.flags).toEqual([]);
    expect(r.suggestions?.map((x) => [x.key, x.points])).toEqual([
      ['ERD_MISSING_ENTITY', 16],
      ['ERD_MISSING_RELATIONSHIP', 12],
      ['ERD_ISA', 4],
      ['NF_KEYS_NOT_MARKED', 5],
    ]);
    expect(r.suggestions!.every((x) => x.status === undefined && x.evidence.startsWith("עמ' 2") && x.reason && x.places?.every((p) => p.page === 2))).toBe(true);
    // The same key twice: its places are added up, one per item.
    expect(r.suggestions![0].places?.map((p) => p.x)).toEqual([0.1, 0.2, 0.1, 0.2]);
    expect(gradeOf(r)).toBe(100);
    expect(r.review).toEqual(['הערה לבודק']);
  });

  test('accepted via grade-edits.json they count, capped by section', () => {
    // ERD: 16 + 12 + 4 = 32, capped at 30; 3NF: 5.
    const [edited] = applyEdits([results.get(SUGGESTS)!], exercises.ex1.comments, accepted).results;
    expect(gradeOf(edited)).toBe(65);
    expect(fs.readFileSync(path.join(s.root, 'results', 'ex1', 'feedback', `${SUGGESTS}.txt`), 'utf8')).toContain('ציון: 65');
  });

  test('unknown key from AI is rejected by schema → retry → review', () => {
    expect(s.starts('review', BAD_KEY)).toHaveLength(2);
    const r = results.get(BAD_KEY)!;
    expect(r.suggestions).toBeUndefined();
    expect(r.flags).toEqual([]);
    expect(r.review).toContain(AI_REVIEW_UNAVAILABLE);
    expect(r.review.join('\n')).toContain('אינו תואם לסכמה');
  });

  test('failedStatements classification drives DDL_ERRORS', () => {
    const r = results.get(FAILED)!;
    expect(keys(r)).toEqual(['DDL_ERRORS']);
    expect(r.flags[0].detail).toBe(`פקודה ${sensorIndex() + 1} (tblSensor): חסר פסיק לפני installationDate`);
  });

  test('with the AI table map, a missing table next to a lookup table is MISSING_TABLE; without the AI, a review', () => {
    const r = results.get(MISSING)!;
    expect(keys(r)).toEqual(['MISSING_TABLE']);
    expect(r.flags[0].detail).toBe('חיישן');
    const noAi = results.get(MISSING_NO_AI)!;
    expect(noAi.flags).toEqual([]);
    expect(noAi.review.join('\n')).toContain('tblDistrict');
    expect(noAi.review).toContain(AI_REVIEW_UNAVAILABLE);
  });

  test('table map entries for an unknown entity or table are ignored with a review', () => {
    const r = results.get(BAD_MAP)!;
    expect(r.flags).toEqual([]);
    expect(r.review).toHaveLength(1);
    expect(r.review[0]).toContain('Spaceship → tblVehicle');
    expect(r.review[0]).toContain('Road → tblNowhere');
    expect(r.review[0]).not.toContain('tblDevice');
  });

  test('a stage that throws for one submission is a review reason; the others still run', () => {
    expect(results.size).toBe(7);
    const r = results.get(THROWS)!;
    expect(r.graded).toBe(true);
    expect(r.flags).toEqual([]);
    expect(r.review.join('\n')).toContain('חילוץ ההגשה נכשל');
    expect(r.review.join('\n')).toContain('סקירת ה-AI נכשלה');
    expect(r.review).toContain(AI_REVIEW_UNAVAILABLE);
  });

  test('the review reads only the work dir and a reference folder with the fact sheet, the brief and the solution', () => {
    const [call] = s.starts('review', FAILED);
    const dirs = call.args.slice(call.args.indexOf('--add-dir') + 1, call.args.indexOf('--no-session-persistence'));
    const reference = path.join(s.root, '.cache', 'ai', 'ex1', 'reference');
    expect(dirs).toEqual([s.work(FAILED), reference]);
    expect(fs.readdirSync(reference)).toContain('schema.sql');
    expect(fs.readdirSync(reference).every((f) => ['facts.json', 'brief.pdf', 'solution.pdf', 'schema.sql'].includes(f))).toBe(true);
    expect(fs.readFileSync(path.join(reference, 'schema.sql'), 'utf8')).toBe(SCHEMA);
    // The prompt holds the allowed keys and the failed statement with its error, not the keys of the automatic checks.
    const prompt = call.args[call.args.indexOf('-p') + 1];
    const run = JSON.parse(fs.readFileSync(s.work(FAILED, 'ddl-run.json'), 'utf8')) as DdlRunFile;
    expect(prompt).toContain('ERD_MISSING_ENTITY');
    expect(prompt).toContain(`index ${sensorIndex()}`);
    expect(prompt).toContain(run.statements[sensorIndex()].error!.message);
    expect(prompt).toContain(reference);
  });

  test('the review is cached until one of its inputs changes', () => {
    s.reviewAgain();
    expect(s.starts('review', SUGGESTS)).toHaveLength(1);
    expect(s.starts('review', FAILED)).toHaveLength(1);
    fs.appendFileSync(s.work(SUGGESTS, 'ddl-run.json'), '\n');
    s.reviewAgain();
    expect(s.starts('review', SUGGESTS)).toHaveLength(2);
    expect(s.starts('review', FAILED)).toHaveLength(1);
  });
});

test('a missing reference file: the review runs without it and its review.json says so', () => {
  const s = pipelineRoot();
  try {
    const id = '900302';
    s.submission(id, SCHEMA, reviewAnswer());
    s.save();
    // Only reviewAll runs, with the brief's path pointing nowhere and the schema as its only other reference (the
    // other references are course material, which a checkout may not have).
    const pipelines = req('exercises/pipelines.ts');
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '-e',
        `(async()=>{const r=${pipelines}.pipelines.ex1.review;r.references={'brief.pdf':'/nonexistent/brief.pdf','schema.sql':r.references['schema.sql']};` +
          `await ${req('grader/ai/review.ts')}.reviewAll('ex1',${req('grader/manifest.ts')}.loadManifest('ex1'),{});})().catch((e)=>{console.error(e);process.exit(1)})`,
      ],
      { env: s.env, encoding: 'utf8' },
    );
    const review = JSON.parse(fs.readFileSync(s.work(id, 'review.json'), 'utf8'));
    expect(review.ai).toBe(true);
    expect(review.reviews).toEqual([expect.stringContaining('בלי קובץ הייחוס brief.pdf')]);
    expect(fs.readdirSync(path.join(s.root, '.cache', 'ai', 'ex1', 'reference'))).toEqual(['schema.sql']);
  } finally {
    s.cleanup();
  }
});

/** `npm run grade -- ex1 <args>` against the data root of `env`. */
const gradeCli = (env: NodeJS.ProcessEnv, ...args: string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', path.join(ROOT, 'grader', 'cli.ts'), 'ex1', ...args], { cwd: ROOT, encoding: 'utf8', env });
const FULL_GRADE_FIRST = 'Run a full grade first (npm run grade -- ex1); AI answers are cached.';

test('--skip-ai grades DDL and adds the AI-unavailable review', () => {
  test.setTimeout(180_000);
  const s = pipelineRoot();
  try {
    const id = '900301';
    s.submission(id, mutate(['roadNo int primary key,', 'roadNo int not null unique,']), reviewAnswer());
    s.save();
    // No submissions folder: the CLI must not run prepare, since the student's work folder exists.
    const cli = gradeCli(s.env, '--student', id, '--skip-ai');
    expect(cli.status, cli.stderr).toBe(0);
    expect(cli.stdout).toContain('Grading ex1: 1 submission(s)');
    expect(s.starts('extract')).toEqual([]);
    expect(s.starts('review')).toEqual([]);
    const r = JSON.parse(fs.readFileSync(path.join(s.root, 'results', 'ex1', 'results.json'), 'utf8'))[0] as StudentResult;
    expect(r.id).toBe(id);
    expect(keys(r)).toEqual(['NO_PK']);
    expect(r.review).toContain(AI_REVIEW_UNAVAILABLE);
  } finally {
    s.cleanup();
  }
});

test.describe('--student re-grades one prepared submission and never prepares', () => {
  test.describe.configure({ mode: 'serial' });

  const [A, B, GONE] = ['900401', '900402', '900403'];
  let s: ReturnType<typeof pipelineRoot>;
  /** What a refused run must leave as it was. */
  const snapshot = () => ({
    manifest: fs.readFileSync(s.work('manifest.json'), 'utf8'),
    results: fs.readFileSync(path.join(s.root, 'results', 'ex1', 'results.json'), 'utf8'),
    work: fs.readdirSync(s.work()).sort(),
    artifacts: [A, B].map((id) => fs.readdirSync(s.work(id)).sort()),
  });
  const refused = (id: string) => {
    const before = snapshot();
    const cli = gradeCli(s.env, '--student', id);
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain(FULL_GRADE_FIRST);
    expect(cli.stdout).not.toContain('Grading ex1');
    expect(snapshot()).toEqual(before);
  };

  test.beforeAll(() => {
    test.setTimeout(300_000);
    s = pipelineRoot();
    for (const id of [A, B, GONE]) s.submission(id, SCHEMA, reviewAnswer());
    s.stages();
    gradeIn(s.root, 3);
    // A Moodle download is there: a prepare would run, and rebuild .work for everyone.
    fs.mkdirSync(path.join(s.root, 'exercises', 'ex1', 'הגשות'), { recursive: true });
  });
  test.afterAll(() => s?.cleanup());

  test('--student keeps the other submissions\' results and members', () => {
    test.setTimeout(180_000);
    const results = () => new Map((JSON.parse(fs.readFileSync(path.join(s.root, 'results', 'ex1', 'results.json'), 'utf8')) as StudentResult[]).map((r) => [r.id, r]));
    const manifest = () => new Map((JSON.parse(fs.readFileSync(s.work('manifest.json'), 'utf8')) as Submission[]).map((x) => [x.id, x]));
    const [before, subsBefore] = [results(), manifest()];
    expect(before.get(B)!.students).toEqual([B]);
    const cli = gradeCli(s.env, '--student', A);
    expect(cli.status, cli.stderr).toBe(0);
    expect(cli.stdout).toContain('Grading ex1: 1 submission(s)');
    const [after, subsAfter] = [results(), manifest()];
    expect([...after.keys()].sort()).toEqual([A, B, GONE]);
    for (const id of [B, GONE]) {
      expect(after.get(id)).toEqual(before.get(id));
      expect(subsAfter.get(id)!.members).toEqual(subsBefore.get(id)!.members);
      expect(fs.readdirSync(s.work(id))).toEqual(expect.arrayContaining(['extract.json', 'ddl-run.json', 'review.json']));
    }
  });

  test('--student refuses a submission with no work folder', () => {
    fs.rmSync(s.work(GONE), { recursive: true });
    refused(GONE);
    // A work folder the manifest doesn't list.
    fs.mkdirSync(s.work('900404'));
    refused('900404');
  });

  test('--student refuses when its manual folder is newer', () => {
    const past = new Date(Date.now() - 60_000);
    const manual = (folder: string) => {
      fs.mkdirSync(path.join(s.root, 'manual-submissions', 'ex1', folder), { recursive: true });
      fs.writeFileSync(path.join(s.root, 'manual-submissions', 'ex1', folder, 'new.pdf'), '%PDF-1.4 synthetic');
    };
    // A Moodle submission replaced by manual-submissions/ex1/<participant ID>/.
    fs.utimesSync(s.work(A), past, past);
    manual(A);
    refused(A);
    // A manual submission m<ID number> whose folder changed after the prepare.
    const id = 'm000000018';
    fs.mkdirSync(s.work(id));
    fs.utimesSync(s.work(id), past, past);
    fs.writeFileSync(s.work('manifest.json'), JSON.stringify([...JSON.parse(fs.readFileSync(s.work('manifest.json'), 'utf8')), { id, source: 'manual', manual: true }]));
    manual('000000018');
    refused(id);
  });
});

test('an unknown argument stops the grade run before any work', () => {
  const s = pipelineRoot();
  try {
    s.submission('900501', SCHEMA, reviewAnswer());
    s.save();
    const cli = gradeCli(s.env, '--student', '900501', '--no-such-option');
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain('--no-such-option');
    expect(cli.stderr).toContain('Usage: npm run grade');
    expect(cli.stdout).toBe('');
    expect(fs.existsSync(s.work('900501', 'extract.json'))).toBe(false);
    expect(fs.existsSync(path.join(s.root, 'results'))).toBe(false);
  } finally {
    s.cleanup();
  }
});

test('Playwright failing without writing results is a failed grade run', () => {
  const s = pipelineRoot();
  try {
    // An ungradable submission: no stage runs for it, so Playwright starts at once. It rejects 0 workers.
    fs.mkdirSync(s.work('900601'), { recursive: true });
    fs.writeFileSync(s.work('manifest.json'), JSON.stringify([{ id: '900601', source: 'x', error: 'לא נמצא מסמך הגשה' }]));
    const cli = gradeCli(s.env, '--student', '900601', '--skip-ai', '--workers=0');
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain('The grade run produced no results');
  } finally {
    s.cleanup();
  }
});
