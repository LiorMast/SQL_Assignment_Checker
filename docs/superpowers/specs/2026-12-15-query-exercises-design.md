# Query exercises (Ex2, Ex3, …): design

_Approved 2026-12-15 in the planning conversation. This is the approved plan, kept with the code._

## Context

Ex2 (due Dec 16 23:59, updated Dec 8) asks for 5 SQL queries on Ex1's schema, 20 points each: Q1 (parts a, b, c: find bad data), Q2, Q3, Q4 and Q5 (outer joins only). Q6 and Q7 were removed, and Q2 and Q4 no longer require sorting. The updated brief and staff solution are in `exercises/ex2/`. Submissions are PDFs with queries as text, sometimes as screenshots, often alongside the student's own INSERTs and result screenshots.

The goal is to grade Ex2 the way Ex1 is graded: the AI copies each answer verbatim, SQL Server runs it, and the AI suggests comments that the grader accepts in the GUI. The query-running part is built as a shared kit (`grader/queries/`), so that Ex3 (set operators, due Dec 27) and later query exercises are configuration only. Ex3 itself is a later follow-up.

Decisions made in the conversation:
- **Wrong results:** an exact, computed difference against the corrected staff queries on our own test data. The AI turns it into a suggested comment, which costs nothing until accepted. A result mismatch never deducts automatically.
- **Automatic deductions** (deterministic, as in Ex1):
  - a query that fails to run, only when the AI classifies the failure as the student's error and the text is verbatim and not from OCR;
  - a missing answer;
  - a forbidden construct (view or temporary table);
  - Q5 without an outer join.
- **Table and column names vary between submissions.** Each name SQL Server rejects is resolved by the AI's name map first (B), then by closest-name matching against the reference schema (A). Only rejected words are renamed. Every rename is recorded and shown, and a rename never costs points.
- **Solo submissions:** review only, as today (the 0-point GROUP_SIZE note plus a review reason), with a visible "ביחיד" tag on the group. (The 350011 forum rule applies to מדעי המחשב.)
- **Moodle worksheets** for Ex2 come later. A run without them works: lateness isn't checked, and members are matched by name only.

## Reference material (exercises/ex2/reference/)

- **Schema:** `exercises/ex1/reference/schema.sql`, shared and not copied.
- **`queries.sql`:** the staff queries, corrected, one block per answer key (`-- @q1a`, …) plus accepted variants (`-- @q3 alt: <why>`). The fixes are listed in the sign-off doc:
  - 1a: compare with `EndDate`, not `eventDateTime`.
  - Q2: the fleet has no name column; the query returns `fleetNo` and `district`.
  - Q3: add `licenseType`.
- **`data.sql`:** my hand-written test data. A comment names the edge case each row tests. Dates for Q3 are relative to `GETDATE()`, and the data avoids zones where valid readings disagree (for example, six months ± 2 weeks, or birthdays later in the year). Edge cases taken from real mistakes:
  - 1a: an open trip (EndDate NULL); events before the start and after the end.
  - 1b: the year boundary.
  - 1c: equal license types.
  - Q2: a vehicle with 2 assignments (DISTINCT), the year 2019, exactly 5 seats, a vehicle with no assignment.
  - Q3: a trip by another driver on the same vehicle (joining on the plate only is wrong); old assignments.
  - Q4: exactly 1.5×, non-consecutive sections, sections of different roads.
  - Q5: a fleet with no vehicles (a LEFT JOIN from the fleet is wrong); vehicles with and without assignments.
- `facts.json` built by `npm run facts -- ex2`. The grader reads it before grading.

## The shared kit: `grader/queries/`

| File | Job |
|---|---|
| `types.ts` | `QueryExercise` spec: `questions[{ key: 'q1a', section: 'q1', title, requires?: ('outer-join' \| 'set-operator')[] }]`, `forbid` (view, temp-table), paths of schema/data/queries. |
| `reference.ts` | Parses `queries.sql` markers → `{ key, variants: { sql, note? }[] }`. |
| `names.ts` | Pure. Tokenizes the SQL (identifiers, `[..]`, `".."`; skips strings and comments) and maps aliases and table names to tables in FROM/JOIN (including comma lists). Parses 207/208 errors into the rejected names. `resolve()` tries the AI map, then the closest match. Renames occurrences:<ul><li>a qualified `V.fleetNo` is renamed only when V's table lacks the column;</li><li>a bare name is renamed only when no table in the query has it.</li></ul>**Closest match:** the normalisation of `tableKey` (moved from `exercises/ex1/ddl-checks.ts` into here and imported back), then a unique Levenshtein minimum (≤1 for short names, ≤2 for longer ones), limited to the tables in the query. An ambiguous or missing match stays unresolved. |
| `compare.ts` | Pure. Normalises values (trims char padding, rounds numbers, dates to `YYYY-MM-DD` or ISO, NULL). Matches student columns to reference columns by value overlap (greedy; ties broken by name, then position). Compares rows as a multiset → missing rows, extra rows, duplicates, missing and extra columns, with up to 10 sample rows. Compares against every variant; a match with any variant is a match, otherwise the closest variant is reported. |
| `constructs.ts` | Pure regexes on SQL with comments and strings removed: view, `#temp`, `SELECT … INTO`, table variable; outer join; set operator. |
| `run.ts` | One sandbox per submission: schema + data (must load cleanly, or the run fails with a review reason), then for each answer `BEGIN TRAN` → query → capture the last result set → `ROLLBACK`. The reference variants run in the same sandbox, so both see the same `GETDATE()`. Rejected names go through the rename loop (at most 10 passes), with the dialect fallback (`grader/sql/dialects.ts`) for syntax errors. Writes `.work/<ex>/<id>/query-run.json` (per key: source, SQL as run, renames, ok/error/timeout, row samples, diff, constructs, unverified). |
| `pipeline.ts` | `queryPipeline(spec): ExercisePipeline`:<ul><li>`runSql` = run.ts;</li><li>review context, per question: SQL, status, renames, diff summary with sample rows, constructs;</li><li>references: brief.pdf, solution.pdf, queries.sql, schema.sql, data.sql, facts.json;</li><li>`facts`;</li><li>`submissionSql`: one row per answer.</li></ul>The extract also gets schema.sql, for the name map. |
| `grade.ts` | `gradeQueries(spec, C)`:<ul><li>missing answer → `*_MISSING` (only when `extract.ai`);</li><li>failed and classified as `student-error` and trusted → `*_ERROR`; `other-dialect` → 0-point note; anything else → review;</li><li>forbidden or required construct → flag;</li><li>OCR or unverified text → review only, never deducts;</li><li>AI suggestions → `suggestFromReview`.</li></ul> |
| `comments.ts` | `perQuestion(sections, kinds)` expands kinds whose texts and points the exercise passes in literally (so `vN.ts` stays frozen) into one comment per question (`Q2_DUPLICATES`, section `q2`). A question with parts (Q1) gets per-unit comments, one item per part, capped at the section's points. |

Reused unchanged: `runAi` and the cache, `verbatim.ts` (`unverifiedStatements`), `copyReferences`, `splitStatements`, `Grader`, `defineGradeSpec`, reports, apply-edits, GUI document view and pins.

## Changes to shared code (Ex1 behaviour stays the same)

- **`grader/sql/sandbox.ts`:** export `withSandbox(name, fn(runnerPool))` (lock + create + runner + drop) and build `runInSandbox` on it. `execute` gets `{ rows }`: `arrayRowMode` (Q4 has two `sectionNo` columns) keeps the last result set's column names and rows, capped at 5,000 with a `truncated` flag. `SandboxRun` gets `renames?`.
- **`grader/ai/extract.ts`:** an extract schema per exercise. The part kinds and answer keys come from `ExercisePipeline.extract`, and `constraintsListed` is Ex1 only. There's a new `names: { name, table?, means }[]` field, validated against the reference schema; invalid entries are dropped with a review reason. The CREATE TABLE fallback and completeness check apply only to a `ddl` answer.
- **`grader/ai/review.ts`:** `reviewSchema(info, extra)`. Ex1 adds `tableMap` and `failedStatements`; queries add `failedQueries[{ key, cause, note }]`, where the causes include `schema-name` (a name the reference schema doesn't have, such as a fleet name: never deducts). `partsPrompt` prints the constraint count only when it is there. Move Ex1's suggestion loop into a shared `suggestFromReview(review, C, g)`.
- **`grader/ai/facts.ts`:** parts = the exercise's section keys; kinds come from `FactsSpec.kinds` (Ex1 keeps its list).
- **`exercises/registry.ts`:** optional `sectionParts` (section → extract part kinds), which replaces `SECTION_PART` in `gui/doc/doc-info.ts`. Ex1 uses `{erd:['erd'], nf:['tables'], …}` and Ex2 `{q1:['q1a','q1b','q1c'], q2:['q2'], …}`.
- **GUI:**
  - `gui/client/grades/submission-panel.ts`: per question, a label, status, renames, error, AI cause, a result summary ("תואם לפתרון" / "חסרות 2 שורות…"), and a `<details>` with expected vs actual sample rows. To support this, `SubmissionSql` statements get optional `label`, `renames` and `result`.
  - `gui/client/doc/facts-panel.ts`: section titles come from the doc info instead of the fixed ERD/3NF/DDL list (`FactCheck.part` becomes a string).
  - `gui/client/grades/group-tags.ts`: a "ביחיד" tag when `memberNames.length === 1`, styled as a warning ("ביחיד ללא אישור") when the GROUP_SIZE flag is present.

## Ex2 configuration (exercises/ex2/)

- `exercise.ts` (the spec: questions q1a, q1b, q1c, q2–q5; `forbid` view and temp tables; q5 `requires: ['outer-join']`), `sections.ts` (q1–q5, 20 points each), `comments.ts` + `comments/v1.ts` + `CHANGELOG.md` (DRAFT until sign-off), `grade.spec.ts` (`defineGradeSpec('ex2', gradeQueries(spec, C))`), `ai/extract.md`, `ai/review.md`, `ai/facts.md` (adapted from Ex1's prompts: answers per question key, the name map, `failedQueries`, how to read a diff, accepted readings such as NOT EXISTS vs LEFT JOIN or the full name in two columns).
- Draft comments for each question (the points are for sign-off):
  - Automatic: `MISSING` (the question's points), `ERROR` 5, `FORBIDDEN` 5, plus `Q5_NO_OUTER_JOIN` 10.
  - AI: `COLUMNS` 3, `DUPLICATES` 3, `CONDITION` 5, `JOIN` 5, `LOGIC` 10.
  - 0-point notes shared across questions: `OTHER_DIALECT`, `OCR_SOURCE`.
- Register it in `exercises/registry.ts`, `exercises/pipelines.ts` and the `ex2` project in `playwright.config.ts`. Make the usage text in `grader/cli.ts` generic.
- Docs:
  - `docs/superpowers/specs/2026-12-15-query-exercises-design.md` (this design);
  - `docs/signoff/ex2.md` (reference fixes, variants, data edge cases, comments and points for sign-off);
  - CLAUDE.md: an architecture paragraph on the query kit.

## Decided while building

- **Batches, not statements.** An answer runs as SSMS runs it: split on `GO` lines only (`splitBatches` in `grader/sql/split.ts`), so a `DECLARE` stays with the `SELECT` that uses it. `USE` lines are dropped.
- **One session per answer**, inside `BEGIN TRAN` … `ROLLBACK`. An answer that commits or rolls back by itself is marked `endedTransaction` and gets a review reason. The data is not reloaded.
- **The AI's name map is checked in `run.ts`**, against the sandbox's catalog: the extract has no catalog. An entry that names nothing in the reference schema is dropped, with a review reason.
- **A missing answer is graded from `extract.json`**, so it is flagged even when the run failed.
- **Comment keys follow `questionComment(section, kind)`.** The kinds give `Q2_MISSING` and the like. A required construct gives `Q<n>_NO_<CONSTRUCT>`, for example `Q5_NO_OUTER_JOIN`. A key missing from the table becomes a review reason; the Ex2 self-test checks that every key exists.
- **Shared labels.** `DIALECT_NAMES` moved to `grader/sql/dialects.ts`, the failure causes' Hebrew names to `grader/ai/failure-causes.ts`, and the SQL sources' names to `grader/ai/extract.ts`.
- **The solo tag reads `memberNames`.** The list's `students` falls back to the submission ID when the group is unknown.
- **Not a valid alternative.** `S2.sectionNo - S1.sectionNo = 1` fails in SQL Server: `sectionNo` is `tinyint`, and `1 - 2` overflows on any road with two sections. `data.sql` has no section 0, so `S1.sectionNo = S2.sectionNo - 1` is safe.
- **The verbatim check allows for three more pdftotext artifacts**, found on the first real run (22 of 133 answers unverified, 6 after). A line's last `,` `;` `)` may sit at the line's start, right before a letter: pdftotext puts it there when the code is in a right-to-left paragraph. A parenthesis or quote joins a Hebrew run only on the same line, so a query's closing `)` is not sorted into the Hebrew text after it. A zero-width space counts as a space. Measured on every real extract, no statement of Ex1 or Ex2 becomes unverified, and 30 of Ex1's become verified; Ex1's results change only if Ex1 is graded again.
- **An uploader the worksheets lack is named by their Moodle folder** (`uploaderNames` in the manifest), and the PDF's name for them is that member. Before Ex2's worksheets came in, every group otherwise had an extra member named by participant ID, and the solo tag never showed.

## Order of work

1. Design doc and sign-off doc skeleton.
2. Generalise the shared AI layer and the GUI fact/section mapping, keeping Ex1 green (`npm run selftest`).
3. Sandbox `withSandbox` and row capture.
4. `grader/queries/` pure modules (names, compare, constructs, reference), each with self-tests first.
5. `run.ts`, `pipeline.ts`, `grade.ts` and `comments.ts`.
6. Ex2 configuration: reference queries, data, comments, prompts, registration.
7. GUI: submission panel, facts panel, solo tag.
8. `npm run facts -- ex2`; full run on the 19 real submissions; fill in the sign-off doc with what the run shows.

## Verification

- **Pure self-tests (no SQL Server):**
  - `grader/queries/names.selftest.spec.ts`: `V.fleetNo` → `fleeNo` while `VF.fleetNo` stays; `Vehicles` → `tblVehicle`; the AI map wins over the closest match; an ambiguous name stays unresolved; strings, comments and aliases are never touched.
  - `compare.selftest`: permuted columns, extra and missing columns, duplicates, NULLs, char padding, dates, choice of variant.
  - `constructs.selftest`; the `reference.ts` parser.
- **SQL Server self-tests:**
  - `grader/queries/run.selftest.spec.ts`: rows with duplicate column names; one query's DELETE is rolled back before the next; timeout; the rename loop end to end.
  - `exercises/ex2/selftest.spec.ts`:
    - schema + data load cleanly, and every reference variant returns rows;
    - real mistakes from the submissions each produce a diff: Q2 without DISTINCT, Q5 with an INNER join or from the fleet, Q3 joining on the plate only, 1a checking the start only;
    - valid alternatives match: NOT EXISTS, DATEADD vs DATEDIFF(month), `v.fleetNo`/`productionDate` spellings;
    - grading with the faked AI (`GRADER_CLAUDE_BIN`): `ERROR` only for student-error; OCR → review; missing answer; view → `FORBIDDEN`; Q5 without an outer join.
- `npx tsc --noEmit` and the whole `npm run selftest` (Ex1 included).
- **End to end:**
  - `npm run db:up`, then `npm run grade -- ex2` on the real submissions.
  - Check `query-run.json` for a few known cases: a group that uses `v.fleetNo`/`productionDate` → renamed and matched; one that uses `FleetName` → unresolved, `schema-name`, no deduction; a Q5 with EXCEPT → `Q5_NO_OUTER_JOIN`.
  - Then `npm run gui`: the grades tab's submission panel per question, the doc view's facts panel with Q1–Q5, the solo tag on a solo group without approval and on one with approval.
