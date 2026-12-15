# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A grader for the Ruppin "Database Management" course's SQL exercises (Ex1: ERD, 3NF tables, constraints and SQL Server DDL; Ex2: SQL queries on Ex1's schema; both submitted as PDF). It runs the students' SQL on SQL Server in Docker, asks Claude Code (`claude -p`, the user's subscription, no API key) for judgment-call *suggestions*, and serves a Hebrew RTL GUI where the grader accepts or rejects them. The full design and the decisions behind it are in `docs/superpowers/specs/2026-12-06-sql-assignment-checker-design.md`; the Ex1 rubric sign-off and grading checklist are in `docs/signoff/ex1.md`; the query exercises' design is in `docs/superpowers/specs/2026-12-15-query-exercises-design.md` and Ex2's sign-off in `docs/signoff/ex2.md`.

## Hard rules

- **Never notify students.** Nothing may send email or trigger a Moodle notification. Moodle's "Upload grading worksheet" always notifies students and is never used. Any Moodle write must go through quick grading with `sendstudentnotifications=0` forced. For Ex1, grades are typed in by hand from the GUI's "רשימה להזנה במודל" page.
- **AI suggestions cost nothing until the grader accepts them** in the GUI (`grade-edits.json`). Running SQL stays deterministic.
- **A failure is a review reason, never a deduction.** An error inside a `Grader.check`, a missing artifact, an unavailable AI or OCR'd SQL all become review reasons.
- **The AI may never silently "fix" student SQL.** Extracted SQL must be found verbatim in the PDF text (`grader/ai/verbatim.ts`). SQL that isn't found is marked unverified and gets no automatic deductions.
- Student data (`exercises/*/הגשות/`, `exercises/*/moodle/`, `manual-submissions/*`, `reference material/`, `.work/`, `results/`) is git-ignored and must stay that way.

## Commands

Prerequisites: Node >= 20.12, Docker, Python 3, poppler-utils, tesseract with `heb`, libreoffice, `openssl` (3.x) and the `claude` CLI; `adb` (package `adb`) only for the tablet round trip. Copy `.env.example` to `.env` and set `MSSQL_SA_PASSWORD`.

```bash
npm run setup:py                       # .venv with sqlglot (used by tools/transpile.py)
npm run db:up / npm run db:down        # SQL Server 2022 container on 127.0.0.1:14330

npm run fetch -- ex2                   # download ex2's submissions + grading worksheets from both Moodle courses (read-only)
npm run grade -- ex1                   # full run: prepare → extract → members → sql → review → Playwright
npm run grade -- ex1 --student <id>    # re-grade one already-prepared submission (does not re-prepare)
npm run grade -- ex1 --skip-ai         # no AI; --refresh-ai ignores cached AI answers; --workers=N
npm run report -- ex1                  # rewrite grades.xlsx / feedback / summary from results.json + grade-edits.json
npm run calibrate -- ex1               # per-comment accepted/rejected/pending counts of AI suggestions
npm run facts -- ex1 [--force]         # build exercises/ex1/reference/facts.json (the fact sheet) once, with the AI
npm run gui                            # GUI on http://127.0.0.1:5180 ([--port N] [--dev] [--lan] [--https])

npm run selftest                       # all self-tests (Playwright project "selftest")
npx playwright test --project=selftest grader/text.selftest.spec.ts      # one file
npx playwright test --project=selftest -g "<test title>"                 # one test
npx tsc --noEmit                       # typecheck (TypeScript 7); there is no linter
```

`exercises/ex1/selftest.spec.ts` (the DDL cases) and `grader/sql/*.selftest.spec.ts` need the SQL Server container and `.venv`. The other self-tests fake the AI and Moodle and need neither. A grading run exits with Playwright status 1 whenever any deduction exists: `grader/cli.ts` treats that as success once `results.json` has been written.

## Architecture

**Pipeline (`grader/cli.ts`).** One run of `npm run grade -- <ex>`:
1. `prepare` (`grader/prepare/`) unpacks the Moodle download and `manual-submissions/` into `.work/<ex>/<subId>/`, converts files, extracts page text (with OCR fallback) and writes `.work/<ex>/manifest.json`.
2. `extract` (`grader/ai/extract.ts`) asks the AI for members, section pages and verbatim SQL.
3. Members are resolved against the Moodle worksheets (`grader/moodle/`).
4. The exercise's `runSql` runs the SQL in a sandbox database.
5. `review` (`grader/ai/review.ts`) checks the submission against the exercise's fact sheet and asks the AI for suggested comments. The answer has a `checklist` (a status per fact) and suggestions with `places`, one per item: the point on the page it is about (fractions of the page image the review renders), with the text there when it is text.
6. Playwright runs `exercises/<ex>/grade.spec.ts`: one test per submission, which grades purely from the artifacts in the work folder (`extract.json`, `ddl-run.json`, `review.json`).
7. `grader/reporter.ts` writes `results/<ex>/results.json` plus the reports. Hand edits from `manual-submissions/<ex>/grade-edits.json` are applied on top whenever reports are written (`grader/apply-edits.ts`). A grade the grader types (in the GUI or in grades.xlsx) is never fixed: it is stored as the group's `adjust`, its difference from the computed grade, so the grade = 100 − Σ + adjust (within 0–100) still follows the comments and their points. `results.json` always stays the automatic result.

A lock (`grader/lock.ts`) keeps a grade run and the GUI's jobs from running at the same time.

**Grading model.** `grader/grader.ts` (`Grader`): `flag` records a comment from the table, `suggest` records an AI suggestion (it costs nothing until accepted), and `review` records a manual-review reason. Comments come from a versioned table: `exercises/<ex>/comments/vN.ts`, with `comments.ts` selecting the active version. Comments have numbers and sections. Deductions are capped per section (`sections.ts`), and the grade is 100 − Σ. Number ranges: 1+ belong to the exercise, 101+ to the shared procedure comments (`grader/procedure-comments.ts`), and 201+ to comments added by hand. Once grades have been published with a version, it is frozen: add a new `vN+1.ts` and a CHANGELOG entry instead of editing it.

**Adding an exercise** (a query exercise is mostly configuration: see the query kit below) touches these places: `exercises/registry.ts` (metadata, comments, sections), `exercises/pipelines.ts` (`runSql`, `review`, `submissionSql`), a Playwright project in `playwright.config.ts`, and `exercises/<ex>/{grade.spec.ts, exercise.ts, comments/, reference/, ai/*.md, selftest.spec.ts}`. The exercise's `ai/*.md` files are the system prompts for its AI tasks.

**Moodle fetch (`grader/fetch.ts`, `grader/moodle/client.ts`, `grader/moodle/fetch.ts`).** `npm run fetch -- <ex>` (or the steps tab's "הורדה ממודל" card) logs in with `MOODLE_USERNAME`/`MOODLE_PASSWORD` from `.env` and, in courses 2577 and 2561, finds the assignment "מטלת בית N" / "מטלה N" in the "תרגילי בית" section. It downloads "download all" and the grading worksheet into staging folders (`הגשות/.fetch-<dept>/`), and only when both courses succeeded replaces `הגשות/<dept>/` and `moodle/<dept>.csv`, printing the new / changed / removed submissions. The client is plain HTTP and read-only by construction: GETs plus the login form's one POST, redirects only on the Moodle site, one login attempt per run. Tests point `GRADER_MOODLE_URL` at a fake. Design: `docs/superpowers/specs/2026-12-15-moodle-fetch-design.md`.

**AI layer (`grader/ai/`).** `claude-code.ts` spawns `claude -p` with `--json-schema`, Read-only tools and the submission folder as `--add-dir`. It removes `ANTHROPIC_API_KEY` from the child's environment so the subscription is used. Output is validated with zod. Answers are cached by input hash under `.work/<ex>/<id>/ai/`. In tests, `GRADER_CLAUDE_BIN` points at `fake-claude.ts`, which replays `FAKE_CLAUDE_RESPONSES`. Reference files are copied for the AI by `references.ts`, which converts a Word source (the staff's solution) to PDF once per content, so the cache key stays stable.

**Fact sheet (`grader/ai/facts.ts`).** `npm run facts -- <ex>` asks the AI once (prompt `exercises/<ex>/ai/facts.md`) for what a correct submission holds, part by part (ERD, tables in 3NF, DDL), each fact naming the comment for it when missing or wrong. It is built from the exercise's `facts.sources` (`exercises/pipelines.ts`) and written to `exercises/<ex>/reference/facts.json` (committed). The grader reads it and may edit it, so an existing file is kept unless `--force`. The review gets it as a reference file, and the document view shows each submission's checklist.

**SQL (`grader/sql/`).** Each run gets its own sandbox database, run by the low-privilege login `runner`. Statements are split on `GO`, and `USE` / `CREATE DATABASE` are dropped and recorded. On parse or unknown-type errors, `dialects.ts` transpiles the SQL from mysql, postgres, oracle or sqlite to T-SQL through `.venv` + `tools/transpile.py`, run as `python3 -I` with JSON over stdin/stdout. Valid SQL written in another dialect loses no points. `catalog.ts` reads the `sys.*` tables, which the Ex1 checks (`exercises/ex1/ddl-checks.ts`) compare against `reference/model.ts`.

**Query exercises (`grader/queries/`).** Ex2 (and Ex3 next) are SQL queries on Ex1's schema. Such an exercise declares a `QueryExercise` (`exercises/<ex>/exercise.ts`: the questions and their sections, the constructs it forbids or requires, the files), `reference/queries.sql` (the staff's queries, corrected: a `-- @key` block per answer, `-- @key alt: why` for an accepted variant) and `reference/data.sql` (the test data, a comment per edge case). `queryPipeline(spec)` (`pipeline.ts`) is its `ExercisePipeline`:
- The extract asks for one answer per question and a name map (the student's tables and columns → the reference schema's).
- `run.ts` loads the schema and data into one sandbox and runs the references, then each answer in its own session, in a transaction rolled back after it. A name SQL Server rejects (207/208) is renamed (`names.ts`: the AI's map, else the closest reference name) and the answer runs again. Results are compared as a multiset of rows, columns matched by their values (`compare.ts`). Everything goes to `query-run.json`.
- `grade.ts` deducts only what the student's own text shows: a missing answer, a failure the AI calls their error, a forbidden or missing construct (`constructs.ts`). A result that differs from the staff's is the AI's to suggest. `comments.ts` makes the per-question comments (`Q2_MISSING`, …) that `comments/vN.ts` lists.

**Data roots (`grader/paths.ts`).** Code and exercise material live at `ROOT`. Data folders (`exercises/<ex>/הגשות|moodle`, `.work`, `.cache`, `results`, `manual-submissions`) resolve under `DATA_ROOT`, which is `GRADER_DATA_ROOT` when that is set. Tests and the test GUI server (`gui/test-server.ts`) run against a temp data root, so they never touch real data. The document view's marks live in `manual-submissions/<ex>/annotations/<id>.json`, and the copy pulled back from the tablet next to them as `<id>.tablet.pdf`. Always build data paths with the `paths.ts` helpers.

**GUI (`gui/`).**
- `server.ts` is a plain `node:http` server. Every request passes `checkRequest` in `http.ts`: a Host header check, plus an `X-Grader` header on requests that change data.
- `--lan` (or `--https`) also serves HTTPS on port+1 for the tablet app (`gui/tls.ts`: a local CA in `.cache/tls/`, limited to private IPv4 addresses and `localhost`; the server certificate is reissued on every start). Plain HTTP stays as it is for the PC.
- The tablet app (`?app=1`) follows the group opened on the PC (`gui/api/focus.ts`, `gui/client/focus.ts`). It never moves in the middle of a stroke or while a field is being typed in.
- Routes are registered per area in `gui/api/*.ts`. Pages get live updates over SSE (`events.ts`).
- Long steps (grade, report, selftest) run as child processes through `jobs.ts`, from an allowlisted argv, with no shell.
- The grades tab's document view (`gui/client/doc/`, API in `gui/api/doc.ts`) is the tab's main view: `#/ex/<ex>/grades` opens it on the first listed group (`…/grades/<group>/doc` on that group), while `…/grades/<group>` opens the group list with that row open. It shows a submission's pages as PNGs rendered by poppler, with AI pins, ink, boxes and an annotated-PDF export. An AI suggestion has a pin per place (`DocInfo.anchors` holds a list of items per comment): the place's quote snaps to its line, else the AI's point is used; a pin dragged from an item stores that item (`PinMark.item`) and replaces it alone (`computedPins` in `gui/shared/doc.ts`, shared by the page view and the export). The items of a suggestion with several are approved or rejected one by one too (`GroupEdits.suggestionItems`, from the pin's card or the suggestions list): the suggestion settles once every item is decided, a per-unit comment counts the items kept, and a rejected item's pin is left out. An approved suggestion's places (or approved items) are written in red like a comment from the bank (`approvedSuggestion` in `gui/shared/doc.ts`). The red text has one size per exercise (the toolbar's א−/א+, `gui/doc/settings.ts`, kept in `annotations/settings.json`), the same on every device and in the export. The comments pane has the fact checklist (`gui/client/doc/facts-panel.ts`); a missing or wrong fact scrolls to its pin. Its tablet buttons (`gui/tablet.ts`) push the clean PDF to Samsung Notes over adb and pull the handwritten copy back: connect by USB debugging, or pair wireless debugging once with `adb pair` / `adb connect`. Tests use `gui/fake-adb.ts` through `GRADER_ADB_BIN`.
- In the document view, fingers move and pinch-zoom the pages in code in every tool (`gui/client/doc/tools.ts`); past 200% the pages switch to 400-dpi images (`<N>@2x.png`). A click of the S Pen's side button toggles the eraser: Chrome on the tablet never reports the button as held, only each click, as a `contextmenu`. Its toolbar has the group's "checked" box and grade field (empty follows the deductions; arrows beside it step the grade by one point). It has a full-screen mode, where the toolbar collapses to one row of the editing tools, the box and the grade (remembered). Its side panel (collapsible) has two panes, switched by tabs: the group's comments with the comment bank (`gui/client/doc/bank.ts`), the whole comments table, edited through the grades tab's comments dialog (`gui/client/grades/pool.ts`), whose comments drag onto a page, where their text is written in red (a pin mark with `written: true`, in the export too; each time it deducts: it puts the comment on the group, or deducts it once more through the flag's points, up to its max; such a mark has `deducts: true`, and deleting it gives the points back), or are tapped and then placed with the next tap on a page (the comment tool, once); and the groups (`gui/client/doc/groups-panel.ts`), to open another submission without leaving the pages. The list and the groups pane share one course tab, search, filter and sort (`gui/client/grades/group-filter.ts`), which prev/next follow too. When the groups come from two or more departments, each course has its own tab. A submission's course is its Moodle department from the manifest (`grader/courses.ts`), and groups with none get a "ללא קורס" tab. Opening a group switches to its course. grades.xlsx then has a grades sheet per course (`<sheetName> – <course>`); the Excel import reads them all. The comments-table dialog's "בשימוש" column then also counts each comment's groups per course.
- The top-level students page (`#/students`, `gui/client/pages/students.ts`, data from `grader/students.ts`) lists every exercise's groups from the resolved members and the PDFs' names and ID numbers, with the conflicts and missing data (member review reasons, missing or invalid ID numbers, names the PDF and the group disagree on, an ID number on two people, a partner change between exercises) and who did not submit. It only displays; each problem links to the group in the grades tab. A roster student is the same person across exercises by department and name, because Moodle's participant ID is per assignment.
- The browser code in `gui/client/` is bundled by esbuild on startup (per request with `--dev`). It must not import `node:` modules. `gui/shared/` holds code used by both the server and the client.

## Conventions

- Text the grader or students see (comments, review reasons, feedback, GUI and HTTP error messages) is in Hebrew. CLI output and code comments are in English.
- Self-test files are named `*.selftest.spec.ts`, next to the code they test. `exercises/<ex>/grade.spec.ts` is the real grading run, not a test.
- Moodle courses: 2577 (department folder `מדעי המחשב`) and 2561 (`הנדסת מחשבים`). The submissions layout is `exercises/<ex>/הגשות/<dept>/<Full name>_<participantId>_assignsubmission_file/`. Manual submissions follow `manual-submissions/README.md` (in Hebrew).
