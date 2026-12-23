import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import type { NameMapEntry } from '../../grader/ai/extract';
import type { FakeResponse } from '../../grader/ai/fake-claude';
import { ROOT } from '../../grader/paths';
import { questionComment } from '../../grader/queries/comments';
import { parseReferenceQueries } from '../../grader/queries/reference';
import { runAnswers, type AnswerRun, type QueryRunFile } from '../../grader/queries/run';
import type { StudentResult, Submission } from '../../grader/types';
import type { SubmissionSql } from '../pipelines';
import { exercises } from '../registry';
import { C } from './comments';
import { EX2 } from './exercise';
import { SECTIONS } from './sections';

// The SQL cases need the SQL Server container (`npm run db:up`) and .venv with sqlglot.
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const REFERENCES = parseReferenceQueries(read(EX2.files.queries));
const SETUP = `${read(EX2.files.schema)}\nGO\n${read(EX2.files.data)}`;

/** Runs the answers on Ex2's data next to its reference queries; a key may repeat. */
async function run(label: string, answers: [string, string][], names: NameMapEntry[] = []): Promise<AnswerRun[]> {
  const out = await runAnswers({ sandbox: `s_selftest_ex2_${label}_${process.pid}`, setup: SETUP, references: REFERENCES, answers: answers.map(([key, sql]) => ({ key, sql })), names });
  return out.answers;
}
const failures = (runs: AnswerRun[]) => runs.filter((r) => !r.ok).map((r) => `${r.key}: ${r.error?.message ?? 'timed out'}`);

test('the reference queries answer the questions, and the comments table has every comment the grading flags', () => {
  expect(Object.keys(REFERENCES)).toEqual(EX2.questions.map((q) => q.key));
  for (const section of Object.keys(SECTIONS)) for (const kind of ['MISSING', 'ERROR', 'FORBIDDEN']) expect(C[questionComment(section, kind)], `${section} ${kind}`).toBeDefined();
  for (const q of EX2.questions) for (const c of q.requires ?? []) expect(C[questionComment(q.section, `NO_${c}`)]).toBeDefined();
  expect([C.OCR_SOURCE.points, C.OTHER_DIALECT.points]).toEqual([0, 0]);
  expect(exercises.ex2.sectionParts).toEqual({ q1: ['q1a', 'q1b', 'q1c'], q2: ['q2'], q3: ['q3'], q4: ['q4'], q5: ['q5'] });
  // Q1's parts cost at most the question.
  expect(C.Q1_MISSING).toMatchObject({ points: 1, perUnit: true, max: 3 });
});

test("every reference query and variant runs on the data and returns the rows data.sql's comments promise", async () => {
  const answers = Object.entries(REFERENCES).flatMap(([key, variants]) => variants.map((v): [string, string] => [key, v.sql]));
  const runs = await run('ref', answers);
  expect(failures(runs)).toEqual([]);
  const variantOf = Object.entries(REFERENCES).flatMap(([, variants]) => variants.map((_, i) => i));
  runs.forEach((r, i) => expect(r, `${r.key} variant ${variantOf[i]}`).toMatchObject({ match: true, variant: variantOf[i] }));
  const rows = Object.fromEntries(runs.map((r) => [r.key, r.diff?.expectedRows]));
  expect(rows).toEqual({ q1a: 3, q1b: 2, q1c: 3, q2: 2, q3: 3, q4: 2, q5: 2 });
});

test("the students' real mistakes differ from the reference", async () => {
  const cases: [string, string, Partial<Record<'missingCount' | 'extraCount' | 'duplicates', number>>][] = [
    // q1a: only the start checked.
    ['q1a', 'select E.eventNo, E.eventDateTime, T.tripNo, T.startDate, T.EndDate from tblEvent E join tblTrip T on T.tripNo = E.tripNo where E.eventDateTime < T.startDate', { missingCount: 1 }],
    // q1a: an event exactly when the trip started or ended counted as outside it.
    ['q1a', 'select E.eventNo, E.eventDateTime, T.tripNo, T.startDate, T.EndDate from tblEvent E join tblTrip T on T.tripNo = E.tripNo where E.eventDateTime <= T.startDate or E.eventDateTime >= T.EndDate', { extraCount: 2 }],
    // q1b: the year the vehicle was made counted too.
    ['q1b', 'select S.sensorNo, S.producationDate, V.licensePlate, S.installationDate from tblSensor S join tblVehicle V on V.licensePlate = S.licensePlate where year(S.installationDate) <= V.manufactureYear', { extraCount: 1 }],
    // q1c: any other license type, not only a lower one.
    ['q1c', 'select V.licensePlate, V.licenseType, D.ID, D.licenseType from tblDriver D join tblAssociateTo A on D.ID = A.ID join tblVehicle V on V.licensePlate = A.licensePlate where D.licenseType <> V.licenseType', { extraCount: 3 }],
    // q1c: a ranking without license A never returns a driver who has it.
    [
      'q1c',
      "select V.licensePlate, V.licenseType, D.ID, D.licenseType from tblDriver D join tblAssociateTo A on D.ID = A.ID join tblVehicle V on V.licensePlate = A.licensePlate where case D.licenseType when 'B' then 1 when 'C' then 2 when 'D' then 3 end < case V.licenseType when 'B' then 1 when 'C' then 2 when 'D' then 3 end",
      { missingCount: 1 },
    ],
    // q2: without DISTINCT, each of the two vehicles with two assignments twice.
    [
      'q2',
      'select VF.fleetNo, VF.district, V.licensePlate, V.manufactureYear, V.noOfSeats, M.manufacturerName from tblVehicleFleet VF join tblVehicle V on VF.fleetNo = V.fleeNo join tblManufacturer M on M.manufacturerNo = V.manufacturerNo join tblAssociateTo A on A.licensePlate = V.licensePlate where V.manufactureYear < 2019 and V.noOfSeats > 5',
      { duplicates: 2 },
    ],
    // q3: the trip joined on the vehicle alone (loses two), or on the driver alone (loses two: both drivers drove other vehicles).
    [
      'q3',
      "select D.ID, D.firstName + ' ' + D.lastName, D.licenseType, datediff(year, D.dateOfbirth, getdate()), V.licensePlate, V.manufactureYear, A.associationDate from tblDriver D join tblAssociateTo A on D.ID = A.ID join tblVehicle V on V.licensePlate = A.licensePlate left join tblTrip T on T.licensePlate = A.licensePlate where datediff(month, A.associationDate, getdate()) <= 6 and T.tripNo is null",
      { missingCount: 2 },
    ],
    // q3: IS NULL on the trip's EndDate, which a trip under way lacks: its assignment is returned too.
    [
      'q3',
      "select D.ID, D.firstName + ' ' + D.lastName, D.licenseType, datediff(year, D.dateOfbirth, getdate()), V.licensePlate, V.manufactureYear, A.associationDate from tblDriver D join tblAssociateTo A on D.ID = A.ID join tblVehicle V on V.licensePlate = A.licensePlate left join tblTrip T on T.licensePlate = A.licensePlate and T.ID = A.ID where datediff(month, A.associationDate, getdate()) <= 6 and T.EndDate is null",
      { extraCount: 1 },
    ],
    // q3: the last 11 months instead of the last half year.
    [
      'q3',
      "select D.ID, D.firstName + ' ' + D.lastName, D.licenseType, datediff(year, D.dateOfbirth, getdate()), V.licensePlate, V.manufactureYear, A.associationDate from tblDriver D join tblAssociateTo A on D.ID = A.ID join tblVehicle V on V.licensePlate = A.licensePlate left join tblTrip T on T.licensePlate = A.licensePlate and T.ID = A.ID where datediff(month, A.associationDate, getdate()) < 12 and T.tripNo is null",
      { extraCount: 1 },
    ],
    [
      'q3',
      "select D.ID, D.firstName + ' ' + D.lastName, D.licenseType, datediff(year, D.dateOfbirth, getdate()), V.licensePlate, V.manufactureYear, A.associationDate from tblDriver D join tblAssociateTo A on D.ID = A.ID join tblVehicle V on V.licensePlate = A.licensePlate where datediff(month, A.associationDate, getdate()) <= 6 and A.ID not in (select ID from tblTrip)",
      { missingCount: 2 },
    ],
    // q4: an integer ratio (60 / 40 = 1), and sections that are not consecutive.
    [
      'q4',
      'select R.roadNo, R.roadName, R.roadType, S1.sectionNo, S1.speedLimit, S2.sectionNo, S2.speedLimit, S2.speedLimit - S1.speedLimit from tblSectionOfRoad S1 join tblSectionOfRoad S2 on S1.roadNo = S2.roadNo and S2.sectionNo = S1.sectionNo + 1 join tblRoad R on R.roadNo = S1.roadNo where S2.speedLimit / S1.speedLimit >= 1.5',
      { missingCount: 1 },
    ],
    [
      'q4',
      'select R.roadNo, R.roadName, R.roadType, S1.sectionNo, S1.speedLimit, S2.sectionNo, S2.speedLimit, S2.speedLimit - S1.speedLimit from tblSectionOfRoad S1 join tblSectionOfRoad S2 on S1.roadNo = S2.roadNo and S1.sectionNo < S2.sectionNo join tblRoad R on R.roadNo = S1.roadNo where S2.speedLimit >= 1.5 * S1.speedLimit',
      { extraCount: 2 },
    ],
    // q5: an inner join finds nothing; starting from the fleet adds the fleet that has no vehicle.
    ['q5', 'select VF.fleetNo, VF.district, V.licensePlate, V.manufactureYear, V.licenseType from tblVehicleFleet VF join tblVehicle V on VF.fleetNo = V.fleeNo join tblAssociateTo A on V.licensePlate = A.licensePlate where A.ID is null', { missingCount: 2 }],
    [
      'q5',
      'select VF.fleetNo, VF.district, V.licensePlate, V.manufactureYear, V.licenseType from tblVehicleFleet VF left join tblVehicle V on VF.fleetNo = V.fleeNo left join tblAssociateTo A on V.licensePlate = A.licensePlate where A.ID is null',
      { extraCount: 1 },
    ],
    // q5: IS NULL on associationDate, which an assignment may lack: its vehicle is returned too.
    [
      'q5',
      'select VF.fleetNo, VF.district, V.licensePlate, V.manufactureYear, V.licenseType from tblVehicleFleet VF join tblVehicle V on VF.fleetNo = V.fleeNo left join tblAssociateTo A on V.licensePlate = A.licensePlate where A.associationDate is null',
      { extraCount: 1 },
    ],
  ];
  const runs = await run('mistakes', cases.map(([key, sql]) => [key, sql]));
  expect(failures(runs)).toEqual([]);
  runs.forEach((r, i) => {
    const want = { missingCount: 0, extraCount: 0, duplicates: 0, ...cases[i][2] };
    expect({ match: r.match, missingCount: r.diff?.missingCount, extraCount: r.diff?.extraCount, duplicates: r.diff?.duplicates }, `case ${i} (${r.key})`).toEqual({ match: false, ...want });
  });
});

test('valid alternatives match, also with the names of the student\'s own schema', async () => {
  const answers: [string, string][] = [
    ['q1a', 'select E.eventNo, E.eventDateTime, T.tripNo, T.startDate, T.EndDate from tblEvent E, tblTrip T where E.tripNo = T.tripNo and (E.eventDateTime < T.startDate or E.eventDateTime > T.EndDate)'],
    ['q1a', 'select E.eventNo, E.eventDateTime, T.tripNo, T.startDate, T.EndDate from tblEvent E join tblTrip T on T.tripNo = E.tripNo where E.eventDateTime not between T.startDate and isnull(T.EndDate, getdate())'],
    ['q1b', 'select S.sensorNo, S.producationDate, V.licensePlate, S.installationDate, V.manufactureYear from tblSensor S join tblVehicle V on V.licensePlate = S.licensePlate where S.installationDate < datefromparts(V.manufactureYear, 1, 1)'],
    [
      'q2',
      'select VF.fleetNo, VF.establishDate, VF.district, V.licensePlate, V.manufactureYear, V.noOfSeats, M.manufacturerName from tblVehicleFleet VF join tblVehicle V on VF.fleetNo = V.fleeNo join tblManufacturer M on M.manufacturerNo = V.manufacturerNo where V.manufactureYear < 2019 and V.noOfSeats > 5 and V.licensePlate in (select licensePlate from tblAssociateTo)',
    ],
    [
      'q3',
      "select D.ID, concat(D.firstName, ' ', D.lastName) as name, D.licenseType, datediff(year, D.dateOfbirth, getdate()) - case when dateadd(year, datediff(year, D.dateOfbirth, getdate()), D.dateOfbirth) > getdate() then 1 else 0 end as age, A.licensePlate, V.manufactureYear, A.associationDate from tblAssociateTo A join tblDriver D on D.ID = A.ID join tblVehicle V on V.licensePlate = A.licensePlate where A.associationDate >= dateadd(month, -6, getdate()) and not exists (select * from tblTrip T where T.licensePlate = A.licensePlate and T.ID = A.ID)",
    ],
    [
      'q3',
      'select D.ID, D.firstName, D.lastName, D.licenseType, datediff(year, D.dateOfbirth, getdate()) age, V.licensePlate, V.manufactureYear, A.associationDate from tblAssociateTo A join tblVehicle V on A.licensePlate = V.licensePlate join tblDriver D on A.ID = D.ID where datediff(day, A.associationDate, getdate()) <= 182 and not exists (select * from tblTrip T where T.licensePlate = A.licensePlate and T.ID = A.ID)',
    ],
    // The half year as 6 * 30 days (accepted, docs/signoff/ex2.md): the data has no assignment 5–8 months old.
    [
      'q3',
      "select D.ID, D.firstName + ' ' + D.lastName, D.licenseType, datediff(year, D.dateOfbirth, getdate()), V.licensePlate, V.manufactureYear, A.associationDate from tblAssociateTo A join tblVehicle V on A.licensePlate = V.licensePlate join tblDriver D on A.ID = D.ID left join tblTrip T on T.licensePlate = A.licensePlate and T.ID = A.ID where datediff(day, A.associationDate, getdate()) <= 6 * 30 and T.tripNo is null",
    ],
    // The age by days or months: the drivers' birthday is today, so every way to compute it agrees on any date.
    ...['datediff(day, D.dateOfbirth, getdate()) / 365', 'floor(datediff(day, D.dateOfbirth, getdate()) / 365.25)', 'datediff(month, D.dateOfbirth, getdate()) / 12', '(convert(int, convert(char(8), getdate(), 112)) - convert(int, convert(char(8), D.dateOfbirth, 112))) / 10000'].map((age): [string, string] => [
      'q3',
      `select D.ID, D.firstName + ' ' + D.lastName, D.licenseType, ${age}, V.licensePlate, V.manufactureYear, A.associationDate from tblAssociateTo A join tblVehicle V on A.licensePlate = V.licensePlate join tblDriver D on A.ID = D.ID left join tblTrip T on T.licensePlate = A.licensePlate and T.ID = A.ID where datediff(month, A.associationDate, getdate()) <= 6 and T.tripNo is null`,
    ]),
    [
      'q4',
      'select S2.speedLimit - S1.speedLimit as diff, R.roadNo, R.roadName, R.roadType, S1.sectionNo as prevNo, S1.speedLimit as prevSpeed, S2.sectionNo as nextNo, S2.speedLimit as nextSpeed from tblRoad R join tblSectionOfRoad S1 on R.roadNo = S1.roadNo join tblSectionOfRoad S2 on S2.roadNo = S1.roadNo where S1.sectionNo = S2.sectionNo - 1 and S2.speedLimit >= 1.5 * S1.speedLimit',
    ],
    ['q5', 'select VF.fleetNo, VF.district, V.licensePlate, V.manufactureYear, V.licenseType from tblAssociateTo A right outer join tblVehicle V on V.licensePlate = A.licensePlate join tblVehicleFleet VF on VF.fleetNo = V.fleeNo where A.licensePlate is null'],
    // The student's own schema: V.fleetNo and productionDate (the reference schema keeps the solution's fleeNo and producationDate).
    ['q5', 'select VF.fleetNo, VF.district, V.licensePlate, V.manufactureYear, V.licenseType from tblVehicleFleet VF join tblVehicle V on VF.fleetNo = V.fleetNo left join tblAssociateTo A on V.licensePlate = A.licensePlate where A.ID is null'],
    ['q1b', 'select S.sensorNo, S.productionDate, V.licensePlate, S.installationDate from tblSensor S join tblVehicle V on V.licensePlate = S.licensePlate where year(S.installationDate) < V.manufactureYear'],
  ];
  const runs = await run('valid', answers);
  expect(failures(runs)).toEqual([]);
  runs.forEach((r, i) => expect(r.match, `answer ${i} (${r.key}): ${JSON.stringify(r.diff)}`).toBe(true));
  // The two name columns are the accepted variant.
  expect(runs[5].variant).toBe(1);
  expect(runs[13].renames).toEqual([{ from: 'fleetNo', to: 'fleeNo', table: 'tblVehicle', by: 'match' }]);
  expect(runs[14].renames).toEqual([{ from: 'productionDate', to: 'producationDate', table: 'tblSensor', by: 'match' }]);
});

const FAKE_CLAUDE = path.join(ROOT, 'grader', 'ai', 'fake-claude.ts');
const req = (...p: string[]) => `require(${JSON.stringify(path.join(ROOT, ...p))})`;
/** The main reference query of each question. */
const REF = Object.fromEntries(Object.entries(REFERENCES).map(([key, variants]) => [key, variants[0].sql]));

test.describe('Ex2 through the pipeline (fake claude) and the grading run', () => {
  test.describe.configure({ mode: 'serial' });

  const GOOD = '900301';
  const MIXED = '900302';
  // The good group wrote the vehicle's fleet column as in their own schema (fleetNo).
  const good = { ...REF, q5: REF.q5.replace('VF.fleetNo = V.fleeNo', 'VF.fleetNo = V.fleetNo') };
  const mixed: Record<string, string> = {
    q1a: `create view vEvents as\n${REF.q1a}\nGO\nselect * from vEvents`,
    q1c: REF.q1c,
    q2: REF.q2.replace('select distinct', 'select'),
    q3: REF.q3.replace('select D.ID', 'selct D.ID'),
    q4: REF.q4,
    q5: REF.q5.replace('left outer join', 'inner join'),
  };

  let root: string;
  let env: NodeJS.ProcessEnv;
  let results: Map<string, StudentResult>;
  const work = (...p: string[]) => path.join(root, '.work', 'ex2', ...p);
  const node = (code: string) => execFileSync(process.execPath, ['--import', 'tsx', '-e', `(async()=>{${code}})().catch((e)=>{console.error(e);process.exit(1)})`], { env, encoding: 'utf8' });

  test.beforeAll(() => {
    test.setTimeout(300_000);
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ex2-ai-'));
    const bin = path.join(root, 'claude');
    fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" --import "${pathToFileURL(require.resolve('tsx')).href}" "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
    env = { ...process.env, GRADER_DATA_ROOT: root, GRADER_CLAUDE_BIN: bin, FAKE_CLAUDE_RESPONSES: path.join(root, 'responses.json'), FAKE_CLAUDE_LOG: path.join(root, 'calls.jsonl') };
    const responses: Record<string, FakeResponse> = {};
    const subs: Submission[] = [];
    const roster: string[] = [];
    // Each answer under its heading on page 2, as the AI copies it; the review answers with `review`.
    const submission = (id: string, answers: Record<string, string>, review: object) => {
      const name = `סטודנט ${String.fromCharCode(0x5d0 + subs.length)}`;
      fs.mkdirSync(work(id), { recursive: true });
      fs.writeFileSync(work(id, 'main.pdf'), `%PDF-1.4 synthetic ${id}`);
      const sql = Object.entries(answers).map(([key, q]) => `-- ${key}\n${q}`).join('\n\n');
      fs.writeFileSync(work(id, 'pages.json'), JSON.stringify([{ page: 1, text: `עמוד שער\n${name}\nאישור להגיש לבד`, source: 'text' }, { page: 2, text: sql, source: 'text' }]));
      subs.push({ id, source: 'moodle', dept: 'מחלקה', rootDir: work(id), mainPdf: 'main.pdf', files: [], uploaders: [id] });
      roster.push(`Participant ${id},${name},Submitted for grading`);
      responses[`extract:${id}`] = {
        output: {
          submitters: [{ name }],
          // Each synthetic submission is by one student, with the staff's approval (no GROUP_SIZE).
          approval: { found: true, page: 1, quote: 'אישור להגיש לבד' },
          sections: Object.keys(answers).map((kind) => ({ kind, pages: [2] })),
          answers: Object.entries(answers).map(([key, q]) => ({ key, sql: q, page: 2 })),
          names: [],
        },
      };
      responses[`review:${id}`] = { output: { suggestions: [], checklist: [], failedQueries: [], reviewNotes: [], ...review } };
    };
    submission(GOOD, good, {});
    submission(MIXED, mixed, {
      failedQueries: [{ key: 'q3', cause: 'student-error', note: 'שגיאת כתיב במילה SELECT' }],
      suggestions: [{ key: 'Q2_DUPLICATES', detail: 'חסר DISTINCT', evidence: "עמ' 2: select VF.fleetNo", reason: 'רכב עם שני שיוכים מופיע פעמיים', places: [{ page: 2, x: 0.1, y: 0.4, detail: 'חסר DISTINCT', facts: [] }] }],
    });
    fs.writeFileSync(work('manifest.json'), JSON.stringify(subs));
    fs.writeFileSync(path.join(root, 'responses.json'), JSON.stringify(responses));
    const moodle = path.join(root, 'exercises', 'ex2', 'moodle');
    fs.mkdirSync(moodle, { recursive: true });
    fs.writeFileSync(path.join(moodle, 'מחלקה.csv'), ['Identifier,Full name,Status', ...roster].join('\n') + '\n');

    // What `npm run grade` runs after prepare, then the grading run itself.
    node(
      `const subs=${req('grader/manifest.ts')}.loadManifest('ex2');await ${req('grader/ai/extract.ts')}.extractAll('ex2',subs,{});` +
        `const resolved=${req('grader/moodle/members.ts')}.resolveMembers('ex2',subs);` +
        `for(const s of resolved)await ${req('exercises/pipelines.ts')}.pipelines.ex2.runSql(s);` +
        `await ${req('grader/ai/review.ts')}.reviewAll('ex2',resolved,{});`,
    );
    const grade = spawnSync('npx', ['playwright', 'test', '--project=ex2'], { cwd: ROOT, encoding: 'utf8', env: { ...env, GRADER_EXERCISE: 'ex2' } });
    expect(grade.stdout, grade.stderr).toContain('Grading ex2: 2 submission(s)');
    const all = JSON.parse(fs.readFileSync(path.join(root, 'results', 'ex2', 'results.json'), 'utf8')) as StudentResult[];
    results = new Map(all.map((r) => [r.id, r]));
  });
  test.afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const flags = (id: string) => results.get(id)!.flags.map((f) => `${f.key}:${f.points}`).sort();
  const queryRun = (id: string): QueryRunFile => JSON.parse(fs.readFileSync(work(id, 'query-run.json'), 'utf8'));

  test('a correct submission costs nothing; a name of its own schema is renamed and matches', () => {
    expect(flags(GOOD)).toEqual([]);
    const run = queryRun(GOOD);
    expect(run.answers.map((a) => [a.key, a.ok, a.match])).toEqual(EX2.questions.map((q) => [q.key, true, true]));
    expect(run.answers.find((a) => a.key === 'q5')?.renames).toEqual([{ from: 'fleetNo', to: 'fleeNo', table: 'tblVehicle', by: 'match' }]);
  });

  test('the automatic comments of the mixed submission, and the AI suggestion pending', () => {
    expect(flags(MIXED)).toEqual(['Q1_FORBIDDEN:1', 'Q1_MISSING:1', 'Q3_ERROR:1', 'Q5_NO_OUTER_JOIN:1']);
    expect(results.get(MIXED)!.flags.find((f) => f.key === 'Q3_ERROR')?.detail).toBe('שגיאת כתיב במילה SELECT');
    expect((results.get(MIXED)!.suggestions ?? []).map((s) => s.key)).toEqual(['Q2_DUPLICATES']);
  });

  test("the review is told how each answer ran and how its result differs; the grades tab shows each question's run", () => {
    const calls = fs.readFileSync(path.join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const review = calls.find((c) => c.event === 'start' && c.task === 'review' && c.sub === MIXED);
    const prompt: string = review.args[review.args.indexOf('-p') + 1];
    expect(prompt).toContain('- 2 extra copies of rows the staff');
    expect(prompt).toContain('Answers that failed; classify each one in failedQueries: q3.');
    expect(prompt).toContain('### q1b (שאלה 1ב)\nNo answer was found.');

    const shown: SubmissionSql = JSON.parse(node(`console.log(JSON.stringify(${req('exercises/pipelines.ts')}.pipelines.ex2.submissionSql('${MIXED}')))`));
    const row = (label: string) => shown.statements.find((s) => s.label === label);
    expect(shown.statements.map((s) => s.label)).toEqual(['שאלה 1א', 'שאלה 1ג', 'שאלה 2', 'שאלה 3', 'שאלה 4', 'שאלה 5']);
    expect(row('שאלה 2')).toMatchObject({ ok: true, result: 'שונה מהפתרון – שורות כפולות: 2' });
    expect(row('שאלה 3')).toMatchObject({ ok: false, cause: 'שגיאת הסטודנט: שגיאת כתיב במילה SELECT' });
    expect(row('שאלה 1א')).toMatchObject({ ok: true, result: 'תואם לפתרון' });
    expect(row('שאלה 5')?.rows?.missing).toHaveLength(2);
  });
});
