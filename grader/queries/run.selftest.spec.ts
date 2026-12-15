import { expect, test } from '@playwright/test';
import { runAnswers, type RunInput } from './run';

// Needs the SQL Server container (`npm run db:up`).
const SETUP = `create table tblFleet (fleetNo int primary key, district char(1))
create table tblCar (plate char(8) primary key, fleeNo int references tblFleet(fleetNo), seats int)
insert into tblFleet values (1, 'C'), (2, 'N')
insert into tblCar values ('11111111', 1, 7), ('22222222', 1, 4), ('33333333', 2, 9)`;

const input = (answers: RunInput['answers'], names: RunInput['names'] = []): RunInput => ({
  sandbox: `s_selftest_queries_${process.pid}`,
  setup: SETUP,
  references: {
    q1: [{ sql: 'select c.plate, f.district from tblCar c join tblFleet f on c.fleeNo = f.fleetNo where c.seats > 5' }, { sql: 'select c.plate, f.district from tblCar c join tblFleet f on c.fleeNo = f.fleetNo where c.seats >= 4', note: 'ארבעה מושבים נחשבים' }],
    q2: [{ sql: 'select plate from tblCar where seats < 5' }],
    q3: [{ sql: 'select count(*) as n from tblCar' }],
    q4: [{ sql: 'select 1 as one' }],
    q5: [{ sql: 'select top 1 plate from tblCar order by plate' }],
    q6: [{ sql: 'select district from tblFleet' }],
  },
  answers,
  names,
});

test('each answer runs on the reference data and is compared with every variant; renamed names are recorded', async () => {
  const out = await runAnswers(
    input([
      { key: 'q1', sql: 'SELECT C.plate, F.district\nFROM tblCars C JOIN tblFleet F ON C.fleetNo = F.fleetNo\nWHERE C.seats >= 4' },
      { key: 'q2', sql: 'DELETE FROM tblCar' },
      { key: 'q3', sql: 'SELECT COUNT(*) AS n FROM tblCar' },
      { key: 'q5', sql: 'SELECT plate FROM tblCar ORDER BY plate LIMIT 1' },
      { key: 'q6', sql: 'SELECT FleetName FROM tblFleet', unverified: true },
    ]),
  );
  const at = (key: string) => out.answers.find((a) => a.key === key)!;
  expect(out.missing).toEqual(['q4']);

  expect(at('q1')).toMatchObject({ ok: true, match: true, variant: 1, variantNote: 'ארבעה מושבים נחשבים' });
  expect(at('q1').renames).toEqual([
    { from: 'tblCars', to: 'tblCar', by: 'match' },
    { from: 'fleetNo', to: 'fleeNo', table: 'tblCar', by: 'match' },
  ]);
  expect(at('q1').ran).toBe('SELECT C.plate, F.district\nFROM tblCar C JOIN tblFleet F ON C.fleeNo = F.fleetNo\nWHERE C.seats >= 4');

  // A DELETE returns no rows, and is rolled back before the next answer runs.
  expect(at('q2')).toMatchObject({ ok: true, match: false, noResult: true });
  expect(at('q3')).toMatchObject({ ok: true, match: true });

  expect(at('q5')).toMatchObject({ ok: true, match: true, dialect: 'mysql' });

  expect(at('q6')).toMatchObject({ ok: false, unresolved: ['FleetName'], unverified: true });
  expect(at('q6').error?.number).toBe(207);
});

test("the AI's name map is used first; an entry naming nothing in the reference schema is dropped with a review reason", async () => {
  const out = await runAnswers(
    input([{ key: 'q6', sql: 'SELECT area FROM Fleets' }], [
      { name: 'Fleets', means: 'tblFleet' },
      { name: 'area', table: 'tblFleet', means: 'district' },
      { name: 'Owner', means: 'tblOwner' },
    ]),
  );
  expect(out.answers[0]).toMatchObject({ ok: true, match: true });
  expect(out.answers[0].renames.map((r) => r.by)).toEqual(['ai', 'ai']);
  expect(out.reviews).toEqual(['מיפוי שמות של ה-AI שאינו בסכמת הייחוס ולא נלקח בחשבון: Owner → tblOwner']);
});

test('a reference query that fails is an error of the run, not of the student', async () => {
  const bad = input([{ key: 'q3', sql: 'SELECT 1' }]);
  bad.references.q3 = [{ sql: 'select nothing from nowhere' }];
  await expect(runAnswers(bad)).rejects.toThrow(/q3/);
});

test('an answer that commits the transaction it ran in is marked, since the answers after it see its changes', async () => {
  const out = await runAnswers(input([
    { key: 'q2', sql: 'DELETE FROM tblCar WHERE seats = 4; COMMIT' },
    { key: 'q3', sql: 'SELECT COUNT(*) AS n FROM tblCar' },
  ]));
  expect(out.answers[0]).toMatchObject({ ok: true, endedTransaction: true });
  expect(out.answers[1]).toMatchObject({ ok: true, match: false });
  expect(out.answers[1].endedTransaction).toBeUndefined();
});
