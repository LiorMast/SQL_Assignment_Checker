# Moodle publish dry run — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run publish -- <ex> --confirm <plan id> --dry-run [--groups …] [--rebuild]` (and a panel button) copies the live Moodle's student list and grading state into the local mirror, publishes the plan there, and reports what each member got and that no one was notified.

**Architecture:** The publish's own checks run against the live site, which only gets GETs: the client is typed read-only, `MoodleReader`. The live tables are then synced into the running mirror (`sync.php`, sharing `state.php` with the seed), or the mirror is rebuilt with `--rebuild`. After that, the mirror is previewed, compared with the live plan, published and checked through child processes of `grader/publish.ts` under a scratch `GRADER_DATA_ROOT`. A report JSON next to the plan feeds the CLI and the panel.

**Tech Stack:** TypeScript (tsx, TS 7), Playwright selftests, PHP 8.3 CLI inside `moodlehq/moodle-php-apache`, Postgres, Mailpit, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-15-moodle-publish-design.md`, section "Dry run (on the mirror)".

## Global Constraints
- **The live site gets only the login and GETs.** No dry-run code path may call `MoodleClient.write()` with the live client.
- **Children that write go to the mirror only.** They run with `GRADER_DATA_ROOT` set, which makes the client refuse the live URL, and with `GRADER_MOODLE_URL` read from `.cache/moodle-local/env`. That URL's host must be `127.0.0.1`.
- **Student data stays local.** `.cache/moodle-local/` (survey, seed, sync.json, scratch root) is git-ignored. The report lives in `results/` (git-ignored).
- **Language:** text in the GUI is Hebrew; CLI output and code comments are English.
- **Client code:** `gui/client/` must not import `node:` modules; type-only imports from `grader/` are fine.
- **The plan stays usable:** the real `results/<ex>/moodle-publish/plan.json` must not change, so `--confirm <same id>` still works after a dry run.

## Review Focus
- **A second dry run in a row on the same mirror.** The first run leaves grades, comments, PDFs, flags, and grade rows for partners who have no submission. The sync must restore the live state, so the second run reports no differences (Task 3, step 6).
- **A live student the mirror lacks** (enrolled since the last rebuild) is created with the live user id. A live user id that the mirror's own teacher account already holds stops the run with "rebuild the mirror (--rebuild)" (Task 2, step 5).
- **A stopped mirror** (after a reboot) is started. A mirror that was never built makes the run say to use `--rebuild` (Task 3, step 6).
- **A plan that is not the latest, or a group that changed since the preview:** same errors as the publish, raised before anything touches the mirror (Task 1 tests through `prepare`).
- **Mirror URL safety:** if the mirror env points anywhere but 127.0.0.1, the run refuses before any child is started (Task 2, step 1 test).

---

### Task 1: The dry run's pure core, and `prepare()` shared with the publish

**Files:**
- Modify: `grader/moodle/client.ts`: add `export type MoodleReader = Pick<MoodleClient, 'get'>`.
- Modify: `grader/moodle/grading-page.ts`: `readGradingTable(client: MoodleReader, cmid)`.
- Modify: `grader/moodle/publish.ts`: export `MoodleCourse` (today's internal `Course`) and `prepare`. `readMoodle` and `buildPlan` take `MoodleReader`.
- Create: `grader/moodle/dry-run.ts`
- Test: `grader/moodle/dry-run.selftest.spec.ts`; existing `grader/moodle/publish.selftest.spec.ts` stays green.

**Interfaces:**
- Produces, in `publish.ts`:
  - `export interface MoodleCourse { plan: PlanCourse; table: GradingTable }`
  - `export async function prepare(ex: string, planId: string, groupIds: string[] | undefined, client: MoodleReader, log: (line: string) => void): Promise<{ saved: Plan; ids: string[]; groups: PlanGroup[]; courses: Map<string, MoodleCourse> }>`

    This is publish()'s current first half, unchanged in behavior: the latest-plan check, the ready/unchanged check, a fresh `buildPlan`, and "changed since the preview". `publish()` calls it.
- Produces, in `dry-run.ts`:
  - `export interface RowValue { grade: string; comments: string; feedbackFiles: string[] }`
  - `export interface DryRunStudent { name: string; dept: string; before?: RowValue; after?: RowValue; ok: boolean; problem?: string }`
  - `export interface DryRun { planId: string; mode: Mode; at: string; rebuilt: boolean; pages: { dept: string; url: string }[]; differences: string[]; messages: string[]; groups: { id: string; ok: boolean; students: DryRunStudent[] }[]; notified: { waiting: number; notifications: number; emails: number } }`
  - `export const dryRunFile = (ex: string, planId: string) => <results>/<ex>/moodle-publish/dry-run-<planId>.json`
  - `export function loadDryRun(ex: string, planId: string): DryRun | undefined`: undefined for an id that fails `PLAN_ID`, or when there is no file.
  - `export function planDifferences(live: Plan, local: Plan, ids: string[]): string[]`
  - `export function reportGroups(live: Plan, log: PublishLog, after: Plan): DryRun['groups']`

- [ ] **Step 1: Write the failing tests** in `dry-run.selftest.spec.ts`, using small literal plans with no Moodle:
  - `planDifferences: identical groups give no lines`: expect `[]`.
  - `planDifferences names the group, the member and the field`: the local plan's member has `moodle.grade` `'80.00'` where the live one has `''`. Expect exactly `['111111 Test Student: moodle.grade: live "", local "80.00"']`.
  - `planDifferences: a group missing locally, or another status`: expect `'222222: not in the local preview'` and `'333333: status: live "ready", local "held"'`.
  - `planDifferences ignores groups not chosen`: a difference in an unchosen group gives `[]`.
  - `reportGroups takes before from the live plan, after from the second preview, ok and the problem from the log`: a member with live `moodle.grade ''`, after `'85.00'` and log ok gives `{ before: { grade: '', … }, after: { grade: '85.00', … }, ok: true }`. A log problem `'Moodle does not have the PDF'` ends up on that member with `ok: false`.
  - `loadDryRun refuses a malformed id`: `loadDryRun('ex1', '../x')` is `undefined`.
- [ ] **Step 2: Run** `npx playwright test --project=selftest grader/moodle/dry-run.selftest.spec.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement the pure functions in `dry-run.ts`.**
  - `planDifferences` compares, per chosen id: the group's `status`, `reasons`, `grade`, `comments`, then the students by index: `name`, `participantId`, `dept`, `userid`, `change`, and each `moodle.*` field. A line is `<id>[ <member name>]: <field>: live <JSON>, local <JSON>`.
  - `reportGroups` matches log students to plan students by name and dept.
- [ ] **Step 4: Extract `prepare()` and the `MoodleReader` type** as specified in Interfaces.
- [ ] **Step 5: Run** the dry-run and publish selftests plus `npx tsc --noEmit`. Expected: all pass, no type errors.
- [ ] **Step 6: Commit:** "Publish dry run: the plan comparison and the report's groups".

### Task 2: The mirror sync (`state.php`, `sync.php`) and shared mirror helpers

**Files:**
- Create: `tools/moodle-local/state.php`, `tools/moodle-local/sync.php`, `tools/moodle-local/mirror.ts`
- Modify: `tools/moodle-local/seed.php` (use `state.php`), `tools/moodle-local/seed-data.ts` (pass `rows`, drop the worksheet's grade and feedback), `tools/moodle-local/check.ts` (use `mirror.ts`), `tools/moodle-local/README.md`
- Test: `grader/moodle/dry-run.selftest.spec.ts` (the env guard); then the mirror itself (`setup.sh`, `compare.ts`, `check.ts`)

**Interfaces:**
- `state.php`, moved from or used by `seed.php`:
  - `next_id(string $table, int $id): void`
  - `mirror_student(array $s): void`, where `$s = {userid, firstname, lastname}`.
    - Creates the student with that id: username `u<id>`, email `u<id>@moodle-local.test`, the same fields as today's seed.
    - Updates the name of an existing `u<id>`.
    - Throws `coding_exception("user <id> is the mirror's own <username>: rebuild the mirror (--rebuild)")` when the id belongs to another account.
  - `mirror_enrolments(stdClass $course, array $userids, int $teacherid): void`: enrols the listed students (manual, student role) and unenrols every other manual enrolment except the teacher.
  - `mirror_grading_state(assign $assign, array $rows, int $teacherid): void`. `$rows` are `GradingRow`s.
    1. Delete the assignment's feedback-file areas, `assignfeedback_comments`, `assignfeedback_file`, `assign_grades`, `assign_user_flags`, and the grade item's `grade_grades`.
    2. Per row, the submission:
       - `attempt` `''`: delete that user's `assign_submission` rows, with their plugin rows and areas;
       - otherwise: `get_user_submission(uid, true)`, and set the latest `attemptnumber` to `attempt`.
    3. Per row with `modified !== ''`, the grade record:
       - `get_user_grade(uid, true)`;
       - if `grade` is not empty: set it (`,` read as `.`), with grader = teacher, and call `update_grade`;
       - insert the `comments` (FORMAT_HTML) when they are not empty;
       - for each name in `feedbackFiles`: a stand-in file in `assignfeedback_file/feedback_files/<grade id>` reading "Stand-in for a feedback file on the live Moodle", plus an `assignfeedback_file` row;
       - set `timecreated` and `timemodified` to `modified`.
  - `restore_sequences(): void`: setval of user, course, course_modules and assign_user_mapping to their MAX(id), as at the end of today's seed.
- `sync.php`: `php /tools/sync.php /seed/sync.json`, where the input is `{ teacher: string, courses: { id: number, cmid: number, students: {userid, firstname, lastname}[], rows: GradingRow[] }[] }`. For each course: `mirror_student` for each student, then `mirror_enrolments`, then `mirror_grading_state`. Then `restore_sequences()`. Prints `Synced <n> students, <m> rows`.
- `mirror.ts`:
  - `MIRROR_DB`, `MIRROR_MOODLE`, `MAILPIT`
  - `mirrorEnv(): { url: string; username: string; password: string }`:
    - throws `no local Moodle yet: run the dry run with --rebuild` when `.cache/moodle-local/env` is missing;
    - throws `<file>: GRADER_MOODLE_URL is not the local mirror` when the host isn't 127.0.0.1.
  - `splitName(name): { firstname; lastname }`, moved from `seed-data.ts`.
  - `startMirror(): void`: `docker compose … up -d --wait`, with `MIRROR_DIR` set.
  - `rebuildMirror(survey: LiveSurvey): void`:
    - writes `live.json`;
    - runs `setup.sh` with inherited stdio;
    - sets `MOODLE_TAG` from `.mirror-code`'s first word when `survey.release` is `''`.
  - `syncMirror(courses: MoodleCourse[], teacher: string): string`: writes `seed/sync.json`, runs `sync.php` through `docker compose exec -T -u www-data moodle`, and returns its output.
  - `runCli(root: string, script: string, ...args: string[]): { code: number | null; out: string }`: today's `cli()` from `check.ts`, with the mirror's env; `args` start with the exercise.
  - `copyExercise(ex: string, root: string): void`: today's copy list in `check.ts`.
  - `gradeRows(cmids)`, `waiting()`, `notifications()`, `mails()`, `runAssignCron()`
  - `gradingUrl(cmid: number): string`

- [ ] **Step 1: Write the failing test** `mirrorEnv refuses a mirror URL that is not 127.0.0.1` in `dry-run.selftest.spec.ts`. To let the test point it at a temp file, `mirrorEnv(file = MIRROR_ENV)` takes the file as a parameter. Assert that `GRADER_MOODLE_URL=https://moodle.ruppin.ac.il` throws `/not the local mirror/`, and that a missing file throws `/--rebuild/`.
- [ ] **Step 2: Run it.** Expected: FAIL (module missing).
- [ ] **Step 3: Write `mirror.ts`.** Make `check.ts` use it; `check.ts` keeps its checks and output.
- [ ] **Step 4: Write `state.php` and `sync.php`.** `seed.php` calls `next_id`, `mirror_student`, `mirror_enrolments`, then `mirror_grading_state($assign, $a['rows'], $teacher)` in place of its grades and records loops. The real submissions are still created first, and the adhoc conversion still runs after the seed. `seed-data.ts` passes `rows: a.rows` and stops reading the worksheet's grade and feedback; participants and submissions stay.
- [ ] **Step 5: Verify on the mirror.**
  1. Run `tools/moodle-local/setup.sh`, then `npx tsx tools/moodle-local/compare.ts`. Expected: only the Ex3 submission is listed.
  2. Run `npx tsx tools/moodle-local/check.ts ex1`. Expected: "All checks passed."
  3. Then the Review Focus case on the now-dirty mirror:
     - delete one student's enrolment and `mdl_user` row with psql;
     - feed `sync.php` the survey's ex1 tables;
     - expect the student back with the same id, and `gradeRows` equal to the live rows' grade, comments and times.
  4. Also feed it a row whose userid equals the teacher's id. Expected: the "rebuild" error.
- [ ] **Step 6: Run** `npx playwright test --project=selftest grader/moodle/dry-run.selftest.spec.ts` and `npx tsc --noEmit`. Expected: pass.
- [ ] **Step 7: Update the README** with the sync, `state.php`, and the seed reading rows instead of the worksheet. Then commit: "Moodle mirror: sync the live grading state into the running mirror".

### Task 3: `dryRun()` and the CLI flags

**Files:**
- Modify: `grader/moodle/dry-run.ts`, `grader/publish.ts`, `tools/moodle-local/survey.ts` (`surveyMoodle(client: MoodleReader, …)`), `CLAUDE.md`, the spec's Files and Testing sections
- Test: `grader/moodle/publish.selftest.spec.ts` (CLI validation)

**Interfaces:**
- Consumes: `prepare`, `MoodleCourse` (Task 1); everything in `mirror.ts` (Task 2); `surveyMoodle`.
- Produces: `export async function dryRun(ex: string, planId: string, groupIds: string[] | undefined, client: MoodleReader, options: { rebuild: boolean }, log: (line: string) => void): Promise<DryRun>`. It writes `dryRunFile(ex, planId)`.

- [ ] **Step 1: Write the failing test** `--dry-run needs --confirm, and --rebuild needs --dry-run`. Run `cli('--mode', 'grade', '--dry-run')` and `cli('--confirm', '0123abcd', '--rebuild')`. Each must exit 1 with a usage on stderr that names `--dry-run`, and the fake Moodle must have received no request.
- [ ] **Step 2: Run it.** Expected: FAIL, because today's usage does not name `--dry-run`.
- [ ] **Step 3: Implement `dryRun()`.** It runs these steps in order:
  1. `prepare`
  2. `mirrorEnv()`
  3. with `rebuild`: `rebuildMirror(await surveyMoodle(client, log))`; otherwise `startMirror()` then `syncMirror([...courses.values()], env.username)`
  4. reset the scratch root `.cache/moodle-local/dry-run/` and `copyExercise`
  5. take the baseline counts
  6. `runCli(root, 'grader/publish.ts', ex, '--mode', saved.mode)`, read the scratch plan, then `planDifferences(saved, local, ids)`. If there are differences, write the report with empty `groups` and return.
  7. `runCli(root, 'grader/publish.ts', ex, '--confirm', local.id, '--groups', ids.join(','))`, then read the scratch log
  8. `waiting()`, then `runAssignCron()`, then the notification and email deltas
  9. `runCli(root, 'grader/publish.ts', ex, '--mode', saved.mode)` for the after values
  10. `reportGroups`, with `pages` from `gradingUrl` per course
  11. write the report and remove the scratch root

  A child that fails throws with its output.
- [ ] **Step 4: Add the flags to `grader/publish.ts`.**
  - `--dry-run` and `--rebuild` are booleans. `--dry-run` is valid only with `--confirm`, and `--rebuild` only with `--dry-run`. Add both to `USAGE`.
  - `printDryRun(report)` prints, in order:
    1. the differences, if there are any;
    2. one line per group (`ok        ` or `PROBLEM   `);
    3. per member: `before → after` for the grade, plus `comments`, `PDF` or `—`;
    4. `No one notified: 0 waiting, 0 notifications, 0 emails.`, or `NOTIFIED: …`;
    5. the local grading-page URLs, and `login: teacher (password in .cache/moodle-local/env)`.
  - Exit 0 only with no differences, every group ok and all counts 0. The run holds the same `tryLock(ex, 'publish')`.
- [ ] **Step 5: Run** the selftest, `npx tsc --noEmit` and the full `npm run selftest`. Expected: pass.
- [ ] **Step 6: End to end, with the live site read-only and writes on the mirror only.**
  1. `npm run publish -- ex1 --confirm <latest plan id> --dry-run`. Expected: no differences, every group ok, 0/0/0, exit 0, and `plan.json` byte-identical before and after.
  2. Run it again right away. Expected: the same result (Review Focus 1).
  3. `docker compose -f tools/moodle-local/docker-compose.yml stop`, then a dry run. Expected: it starts the mirror and passes.
  4. Once with `--rebuild` (about 5 minutes). Expected: passes.
- [ ] **Step 7: Docs.** Add the dry run to `CLAUDE.md`'s commands and Moodle publish paragraph, and add `dry-run.ts`, `mirror.ts`, `state.php` and `sync.php` to the spec's Files and Testing. Then commit: "Publish dry run: rehearse a plan on the local mirror".

### Task 4: GUI (job options, API, panel)

**Files:**
- Modify: `gui/jobs.ts`, `gui/api/moodle.ts`, `gui/client/pages/moodle-publish.ts`, `gui/public/app.css`
- Test: `gui/jobs.selftest.spec.ts`, `gui/ui.selftest.spec.ts`

**Interfaces:**
- `JobOptions` gains `dryRun?: boolean; rebuild?: boolean`. In `publishArgs`:
  - `dryRun === true` with a plan and groups gives `['--confirm', id, '--groups', …, '--dry-run']`, plus `'--rebuild'` when `rebuild === true`;
  - `rebuild` without `dryRun`, or `dryRun` with `mode`, throws `bad('הרצת ניסיון היא של תוכנית שנבחרה')`.
- `GET /api/exercises/:ex/moodle/plan` returns `{ plan, log, dryRun }`, where `dryRun` is `loadDryRun(ex, plan.id) ?? null`.
- Panel:
  - **Button:** `data-k="publish-dry-run"`, "הרצת ניסיון (N)". It is enabled when the publish button would be.
  - **Checkbox:** `data-k="publish-rebuild"`, "בנייה מחדש של המודל המקומי (כ-5 דקות)".
  - **Result section:** `data-k="publish-dry-run-result"` holds:
    - each student as a `tr[data-k="dry-run-student"][data-ok]`: name, course, before → after;
    - a notification line: `הודעות לסטודנטים: <w> ממתינות, <n> נשלחו, <e> מיילים`, with class `error` when any count is above 0;
    - the differences as `li`, under "המודל המקומי אינו זהה למודל האמיתי, ולכן לא פורסם בו דבר";
    - one link per course, "טבלת הציונים במודל המקומי – <dept>" (`target=_blank`);
    - the login hint "כניסה: המשתמש teacher, הסיסמה בקובץ ‎.cache/moodle-local/env".

- [ ] **Step 1: Write the failing tests.**
  - jobs: `{ planId, groups, dryRun: true, rebuild: true }` gives `[..., '--dry-run', '--rebuild']`; `{ planId, groups, rebuild: true }` throws; `{ mode: 'grade', dryRun: true }` throws.
  - ui `the dry run button sends the chosen groups, and the report shows each member and the notification count`:
    1. Write a plan and a `dry-run-<id>.json` (one ok member, `notified` all 0) into the test root, then open the Moodle tab.
    2. Expect `[data-k="dry-run-student"][data-ok="true"]` with the member's name, and the text "0 ממתינות".
    3. Tick `publish-rebuild`, intercept `POST /api/jobs` with `page.route`, and click `publish-dry-run`. Expect the body `{ kind: 'publish', exercise: 'ex1', options: { planId, groups: [SUB_ID], dryRun: true, rebuild: true } }`, and no confirm dialog.
- [ ] **Step 2: Run both.** Expected: FAIL.
- [ ] **Step 3: Implement** the job options, the API field and the panel (`dryRunResult(report: DryRun): HTMLElement`), with styles only where the existing `.publish-table` / `.reason` / `.error` classes do not cover them.
- [ ] **Step 4: Run** the two spec files, the full `npm run selftest` and `npx tsc --noEmit`. Expected: pass.
- [ ] **Step 5: Look at it.** Run `npm run gui` and do a dry run from the panel on Ex1. Take a screenshot of the result section, and delete it afterwards: it holds real names.
- [ ] **Step 6: Commit:** "Publish panel: a dry run on the local mirror".
