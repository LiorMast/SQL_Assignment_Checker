# SQL Assignment Checker – system design

## Context

The Ruppin "Database Management" course (lecturer Dizza Beimel) runs four home assignments a year for two Moodle courses: **2577** = ניהול מסדי נתונים (350011) → department folder `מדעי המחשב`, and **2561** = מערכות בסיסי נתונים (320100) → `הנדסת מחשבים`. Ex1's assignment ids, from the worksheet file names: 188053 (2577, "מטלת בית 1") and 188064 (2561, "מטלה 1"). Grading them by hand is slow. A sibling project, `~/Documents/Code_Projects/Assignment_Checker`, already grades an HTML/CSS course:
- TypeScript, with Playwright as the runner
- a numbered, versioned comments table as the rubric
- a human-review GUI on :5170 (this project's GUI uses **:5180**, so both can run side by side)
- xlsx output

This project builds the same kind of checker for SQL, and adds Moodle download/upload, which the sibling never had.

What the material shows (`reference material/`, `exercises/`):
- **Ex1** (submitted, 34 folders; grades due in about a week): ERD (always an embedded image), 3NF tables, SQL Server DDL, and ≥4 constraints that can't be enforced at table level. Story: "Track The Move". The brief states no points.
- **Ex2** (closes 15.12): 7 query questions (100 points) against the official Ex1 schema. The official solution has bugs (Q1a compares against the wrong column, Q3 leaves out a column, Q4 has no ORDER BY).
- **Ex3:** advanced queries (EXISTS, division, GROUP BY/HAVING). **Ex4:** transaction theory, with no SQL.
- **Submissions** come in Moodle's "Download all submissions" layout: `exercises/exN/הגשות/<department>/<Full name>_<moodleParticipantId>_assignsubmission_file/<files>`.
  - The rule is one PDF per pair, and usually only one partner uploads. The partner appears only inside the PDF.
  - Edge cases already seen: both partners uploading the same file, solo submissions and trios with or without an approval, an extensionless .docx, a DDL made only of screenshots, extra .sql/.drawio/.png files, and zips.
- **PDF text extraction** injects text-direction (bidi) control characters, moves quotes around Hebrew literals and splits tokens at line wraps.
- **Course SQL is T-SQL (SSMS + SQL Server Express).** Valid syntax from another dialect (LIMIT, NOW(), AUTO_INCREMENT, MySQL DATEDIFF) earns full points.
- **Moodle (moodle.ruppin.ac.il):** the mobile web service is off, so there are no API tokens.
  - Login is a plain form (username = ID number).
  - The UI is in Hebrew; the language can be switched with `lang=en`.

### Decisions made with the user
| Topic | Decision |
|---|---|
| Judgment (ERD, 3NF, constraints, partial credit, Ex4) | Claude suggests, the user confirms. Nothing suggested counts until it's accepted in the GUI. Running SQL stays deterministic. |
| AI runtime | **Claude Code headless (`claude -p`) on the user's subscription.** No API key. NVIDIA NIM (hosted; the user has a key) is a possible later offload behind the same interface; not built now. |
| Privacy | Sending submissions to the AI is acceptable. |
| Code reuse | Copy the generic parts of Assignment_Checker and adapt them; the live checker is not touched. |
| Moodle | Full download + grade entry through the teacher pages (headless Playwright, the user's credentials), with a diff preview + explicit confirmation. The user is an editing teacher. |
| **No student notifications** | Nothing the checker does may notify students. Verified in Moodle 4.5's code: a **grading-worksheet upload always marks students for a "graded" email** (it has no option, ignores the assignment default, and marking workflow only delays it). Quick grading and the single-student grading form honour `sendstudentnotifications=0`. So the worksheet upload is **never used**; grades go in through **quick grading with notifications off** (§4, §7). The checker itself never sends email. |
| Build order | Ex1 grades within about a week, **typed in by the user** from a copy-ready list in the GUI → Ex2 engine by about 16.12 → Moodle automation → Ex3/Ex4. |
| Ex2 schema | The Ex1 solution `.doc` with **all tracked changes accepted**, used as-is (only what blocks loading test data is fixed, e.g. the reversed trip CHECK). |
| Ex2 answers against the student's own Ex1 schema | A fixed deduction ("instructions not followed"), then the logic goes to review. |
| Ex1 rubric | I draft the comments table with points; the user (and the lecturer if needed) adjusts it. |
| Grade copies | Moodle + a local `grades.xlsx`. The Google Sheets code is dropped. |
| GUI port | **5180** by default (5170 belongs to the other checker). It can be changed with `--port`/`GUI_PORT`; if the port is taken, startup stops with a clear message. |
| Manual submissions | A `manual-submissions/exN/` folder for anything that didn't come through Moodle, or that replaces a Moodle upload (§2a). |
| Procedure violations (not PDF, group size, late, duplicate upload) | My call: 0-point notes + review reasons, no automatic deduction, as in the sibling; the user decides per case. |

## Architecture

```
Moodle 2577 + 2561 ──fetch──► exercises/exN/הגשות/<dept>/<Name>_<pid>_assignsubmission_file/
   ▲                                  │ prepare: unpack, convert, text/OCR, AI extract, pairs
   │                                  ▼
   │                  .work/exN/<subId>/ {files, main.pdf, pages.json, answers.json, members}
   │                                  │ grade: Playwright runner, one test per submission
   │        ┌────────────────┬────────┴─────────┬──────────────────┬───────────────────┐
   │     DDL engine        query engine      AI review          procedure notes
   │    (SQL Server)     (SQL Server +      (claude -p:         (not PDF, group size,
   │                    dialect fallback)   suggested flags)    duplicate, late)
   │                                  ▼
   │       results/exN/results.json ─► GUI review (grade-edits.json) ─► grades.xlsx + Moodle entries
   └──── publish: quick grading, notifications forced off (typed by hand for Ex1; automated later) ◄──┘
```

### 1. Foundation: copied from Assignment_Checker and adapted
Copied nearly unchanged (source paths are in the sibling repo):
- `grader/grader.ts`: the Grader check/flag/review model. An error inside a check becomes a review reason, never a deduction.
- `grader/comments.ts`: the versioned, append-only comments table, with ranges 1+ for the exercise, 101+ for procedure, 201+ for hand-added.
- `grader/grade-spec.ts`: one test per submission.
- `grader/reporter.ts` and `grader/output.ts`: results.json, grades.xlsx with its hidden `grader-data` sheet, feedback. The xlsx layout is simplified to ID, name, grade, comment numbers and feedback.
- `grader/apply-edits.ts`, `grader/edits.ts`, `grader/lock.ts`, `grader/files.ts` (atomic writes), `grader/paths.ts` (`GRADER_DATA_ROOT`), `grader/schedule.ts`, `grader/calibrate.ts`, `grader/cli.ts`.
- The `gui/` shell: the `http.ts` security model, jobs, SSE, rebuild, the grades tab, roster pages, settings. `DEFAULT_PORT` becomes 5180 (the sibling's is at `gui/server.ts:28`).

Dropped: Gmail fetch, Google Sheets, the static site server, DOM/bootstrap checks, honeypot, screenshots.

Extended:
- **Per-section caps.** A comment gets a `section` (e.g. `q2`), and sections declare `points`. A section's deductions are capped at its points, which Ex2's per-question points need. The grade is still `100 − Σ` (capped).
- **Suggested flags.** A flag gets `source: 'auto' | 'ai'` and `suggested: boolean`. `applyEdits` counts a suggested flag only when `grade-edits.json` marks it accepted: `groups[id].suggestions: { "<no>": "accepted" | "rejected" }`.

**Layout:** exercise definitions sit next to the material, as in the sibling: `exercises/exN/{exercise.ts, comments/v1.ts, comments/CHANGELOG.md, reference/, ai/*.md, selftest.spec.ts}`.

**Git-ignored:** the material and `הגשות/` (students' private data), `.work/`, `results/`, `roster.json`, `settings.json`, `.env`, `.moodle-session.json`, `exercises/*/moodle/`, and `manual-submissions/**` except its README.

### 2. Ingestion and extraction (`grader/prepare/`)
For each Moodle folder:
1. **Unpack.** Reuse `extractZip`/`extractNestedZips` (zip-slip guard, junk folders). Detect file types by magic bytes, not extension: an extensionless file is detected as docx.
2. **Classify the files:**
   - the main document (the PDF that isn't an approval)
   - approval documents (name or content includes "אישור")
   - `.sql`, `.drawio` and images
   - if there is no PDF, convert docx/doc to PDF with `libreoffice --headless`
3. **Extract text.** Run `pdftotext -layout` per page, then the `cleanText` normaliser:
   - strip U+200E/F, U+202A–E, U+2066–9
   - normalise smart quotes
   - rejoin tokens split at line wraps inside quotes

   Image-only pages are OCR'd with `pdftoppm` + `tesseract -l heb+eng` and marked `source:"ocr"`. Embedded images (the ERD) are pulled out with `pdfimages` for the GUI.
4. **AI extract** (§6), one call per submission, cached by file hash. The output is:
   - submitters (names + IDs)
   - the pages of each section (assumptions / ERD / constraints / 3NF / DDL, or per question)
   - each answer's SQL, **verbatim**

   **Verification:** after whitespace and bidi normalisation, each SQL span must appear as a substring of the extracted text. If it doesn't, use the deterministic text slice + a review reason, so the AI can never silently "fix" student SQL. A syntax error in OCR'd SQL is never deducted automatically; it is a review reason.
5. **Choose the SQL source.** An attached `.sql` file is used for execution when its CREATE TABLE count matches the PDF's; otherwise the PDF text is used. The choice is recorded and shown.
6. **Members and pairs:**
   - Members are the uploader plus the submitters found in the PDF. IDs are validated with the Israeli ID check digit, then matched against the roster by ID, then by name similarity.
   - Folders with byte-identical files are merged.
   - When two partners uploaded different files, the later one by the worksheet timestamp is graded, plus a review reason.
   - A student who can't be matched → review reason; the fix is made in the pairs page.
7. **Output:** `.work/exN/<subId>/` + `.work/exN/manifest.json`. The submission ID is the uploader's Moodle participant ID.

### 2a. Manual submissions (`manual-submissions/exN/`)
Adapted from the sibling's `manual-submissions/`. Everything here except `README.md` is git-ignored.
```
manual-submissions/
  README.md
  ex1/
    304959/  or  213618283/     ← a Moodle participant ID or a student ID number
      any files (pdf / docx / zip / sql …)
    pairs.json                  ← per-exercise pair overrides: { "<subId>": ["<id>", "<id>"] }
    grade-edits.json            ← the GUI's hand edits (as in the sibling)
```
Rules (applied in `prepare`):
- **Replaces.** A folder whose name matches a Moodle participant ID, or a roster student's ID number, **replaces** that student's Moodle files. Typical cases: a broken upload sent again by email, or the right file arriving after a wrong one.
- **Adds.** A folder for a student with no Moodle submission becomes a new submission. Its members come from the folder's ID + the submitters found in the PDF, as usual.
- **Visible.** Every manual submission gets a 0-point note "הוגש ידנית" (submitted by hand), so it's visible in the grades and the feedback.
- **The pairs page** can upload files into these folders (adapting the sibling's `PUT …/manual/:id` endpoint to any file type) and edits `pairs.json`.

**Roster** (`roster.json`): built from the grading-worksheet CSVs of both courses (identifier `משתתף:N`, full name, status, timestamps; Ruppin's worksheets have **no email or ID-number column**, so partners are matched by name and the pairs page fixes the rest). Lateness is read from Moodle's status text (`… מאוחר`), which already accounts for extensions. For Ex1 the user downloads them by hand into `exercises/ex1/moodle/`; later `fetch` downloads them. Pairs carry over between exercises with per-exercise overrides, reusing the sibling's roster "moves" model.

**Procedure notes** (101+), as 0-point notes + review reasons:
- not submitted as PDF
- group size ≠ 2 with no approval found (the AI classifies approval documents)
- the same file uploaded twice
- late (worksheet timestamp vs. the due date in `schedule.md`)

### 3. SQL execution (`grader/sql/`)
- **Server.** SQL Server 2022 Developer (`mcr.microsoft.com/mssql/server:2022-latest`) runs through `docker-compose.yml`, on `127.0.0.1:14330`, with the SA password in `.env`. Commands: `npm run db:up` / `db:down`; the GUI settings page shows its status. The machine has x86_64, 14 GB RAM and docker.
- **Driver and login.** The driver is `mssql` (tedious). Student SQL runs as a low-privilege login `runner`, `db_owner` of only its sandbox database.
- **Sandbox per run.**
  - Create `CREATE DATABASE [s_<ex>_<id>]`.
  - Split into batches on `GO` lines; drop `USE` / `CREATE|DROP DATABASE`, recording each removal.
  - Run batch by batch with a 10 s timeout, collecting per-batch errors and continuing like SSMS.
  - Introspect, then drop the database.
- **Dialect fallback** ("valid in another runtime → full points"):
  - Only for parse or unknown-object/type errors (102, 156, 195, 2715, …).
  - Transpile with `sqlglot` from mysql → postgres → oracle → sqlite to tsql, using `tools/transpile.py` in `.venv`, run as `python3 -I` with JSON over stdin/stdout.
  - Re-run. The first variant that runs is accepted, with a 0-point note: "נכתב בתחביר MySQL – התקבל".
  - What still fails goes to AI review, which classifies it as a student syntax error, a PDF artifact, or another dialect, and suggests accordingly.

### 4. Ex1 engine: DDL + design review (first)
`exercises/ex1/reference/`:
- **`schema.sql`:** the official solution with its tracked changes accepted and obvious bugs fixed.
- **`model.ts`:** the entities, relationships and required constraints, written independently of any dialect, e.g.
  ```ts
  { entity: 'Event', check: { column: 'severity', range: [1, 5] }, comment: 'MISSING_CHECK' }
  ```

**The user signs off on both before grading.** For example: the official key puts IDENTITY on `fleetNo`, while the brief asks for an auto-running trip number.

Catalog checks (`sys.tables`, `sys.columns`, `sys.key_constraints`, `sys.foreign_keys`, `sys.check_constraints`, `sys.default_constraints`, identity):

| Check | How |
|---|---|
| DDL runs | per-batch errors left after the dialect fallback and artifact classification |
| every table has a PK; composite where needed | catalog |
| an FK for each reference relationship | AI table→entity mapping + catalog |
| enumerations and ranges enforced | a CHECK on the column, or an FK to a lookup table; both are valid |
| auto-numbered keys where required | identity columns |
| efficient data types | rules table (`nvarchar(max)` for short text, `float` for exact values, wrong date/time type, …) |
| ≥ 4 non-table constraints listed | count of items in the extracted section |

**AI review** (suggestions with a quoted excerpt + page):
- **ERD vs. the story:** entities, the vehicle subtypes (ISA), the M:N driver assignment with its date, the weak "segment" entity, trip-in-segment, events, data samples, cardinalities.
- **3NF:** normalisation, and PK/FK marking with the referenced table.
- **Constraints:** whether the four constraints really can't be enforced at table level.
- **Consistency** between the ERD, the 3NF tables and the DDL.
- **The table→entity mapping** that the catalog checks use.

**Comments table** `exercises/ex1/comments/v1.ts`: I draft about 25 comments with points, based on the brief's stated deductions (unmarked keys, inefficient types, missing constraints) and the official solution; the user adjusts them. It then freezes as v1, with a CHANGELOG.

**Ex1 publishing by hand (no notifications):**
1. The GUI's **"רשימה להזנה במודל"** (list for entering in Moodle) page shows, per course, one row per student, in the order of Moodle's grading table (by name): name, participant ID, grade, and the Hebrew feedback, with a copy button per cell. Every member of a pair gets a row, in both courses.
2. The user enters the grades in Moodle's quick-grading table with **"Notify students: No"** set in the footer before saving. The page shows this reminder at the top.
3. **Never** use "Upload grading worksheet": it emails students regardless of settings.

The rows come from one module, `grader/moodle/entries.ts`, which the automated publisher (§7) reuses.

### 5. Ex2/Ex3 engine: queries (by about 16.12)
`exercises/ex2/reference/`:
- `schema.sql`: the Ex1 `.doc` with its tracked changes accepted; only blockers fixed.
- `data.sql`: test data, with **all dates relative to `GETDATE()`** via `DATEADD`, so "last 6 months" is correct on the grading day.
- `q1a.sql …`: the fixed reference answers, plus `alternatives` for interpretations the brief leaves open.
- `questions.ts`:

```ts
q2: { points: 10, ref: 'q2.sql', orderBy: 'required', columns: 'as-listed',
      probes: [{ where: { licensePlate: '5550001' }, expect: 'absent', comment: 'Q2_SEATS' }],
      forbid: ['view', 'temp-table'] }
q5b: { require: ['set-operator'] }      // structure checks on the normalised SQL text
```

Running a query: one restored database per worker; each query runs inside `BEGIN TRAN … ROLLBACK` with a 10 s timeout, using the same dialect fallback.

Comparing results:
1. Columns are matched by value (any permutation). A column-order mismatch is flagged only where the brief fixes the order.
2. Rows are compared as multisets, after normalising decimals, dates and trailing spaces.
3. Duplicates mean a missing DISTINCT.
4. ORDER BY is checked only when the brief requires it.
5. **Probe rows** (edge cases planted in `data.sql`) map to specific comments.
6. **Answers against the student's own schema:** unknown objects (208/207) whose names aren't in the official schema → the `OWN_SCHEMA` deduction (points set by the user) + review of the logic.
7. Anything else gets `Qn_WRONG_RESULT` + a review reason + an AI suggestion. The AI reads the SQL and the expected/actual difference and proposes partial credit.

Ex3 reuses the engine. Ex4 is AI review + a human-confirmed rubric only.

### 6. AI layer (`grader/ai/`): Claude Code headless
- **The interface:** one function, `runAi(task, { files, prompt, schema }) → validated JSON`. One implementation for now, `claude-code.ts`, which spawns:
  ```
  claude -p "<task prompt>" --model opus --effort high --output-format json \
    --json-schema '<schema>' --allowedTools Read --add-dir <.work/exN/subId> \
    --no-session-persistence --system-prompt-file exercises/exN/ai/<task>.md
  ```
  - It runs in the submission's work dir.
  - `ANTHROPIC_API_KEY` is removed from the child's environment so the subscription is used.
  - Claude reads `main.pdf` and the ERD PNGs itself through Read.
- **Validation:** results are checked with zod, with one retry on invalid output. A failure or a usage-limit stop becomes a review reason ("בדיקת AI לא זמינה"), never a deduction.
- **Two tasks.**
  - `extract` (§2).
  - `review`: Ex1 design; Ex2/3 wrong results and the own-schema case; Ex4.
  - Each suggestion is `{commentKey, points, evidenceQuote, page, reason}` in Hebrew. Only existing comment keys are allowed; a new idea becomes a review note.
- **Caching:** results are stored in `.work/exN/<id>/ai/<task>-<inputHash>.json`; `--refresh-ai` forces a new call. Up to 2 calls run concurrently, to stay within the subscription's limits.
- **Testing:** `GRADER_CLAUDE_BIN` points the runner at a fake script that replays recorded JSON.
- **Calibration:** `calibrate` reports, per comment, how often suggestions were accepted or rejected in the GUI. The first submissions the user reviews serve as the calibration set, so there's no separate hand grading.

### 7. Moodle automation (`grader/moodle/`, Playwright + headless Chromium), after Ex2
- **`login`:** credentials come from `MOODLE_USERNAME`/`MOODLE_PASSWORD` in `.env`. The session is saved to `.moodle-session.json`. Pages are opened with `lang=en`. Moodle core URLs and form field names are used, not visible labels.
- **`discover`:** for each course in `settings.json` (`moodle.courses: [2577, 2561]`), read the course name (→ department folder) and list its assignments. Exercises are mapped to assignment cmids once, in settings.
- **`fetch exN`:** per course:
  - `downloadall` → extracted into `exercises/exN/הגשות/<dept>/` (the current layout)
  - the grading worksheet CSV → `exercises/exN/moodle/` (roster, timestamps, current grades)
- **`publish exN`** (quick grading; never the worksheet upload):
  1. Download fresh worksheets (read-only) to get the current Moodle grades/feedback.
  2. Build the entries (§4, `entries.ts`).
  3. The GUI shows the diff against the current Moodle values. The user confirms.
  4. Open the grading table with quick grading on and all rows on one page. Fill only the changed rows' grade and feedback inputs.
  5. **Force `sendstudentnotifications=0`** on the form: set the footer select, or add the field if the select is missing. Before saving, read back the form data that will be posted, and **abort if it isn't `0`**.
  6. Save, reload, and verify that the saved values match the confirmed diff.
  7. Record a snapshot in `results/exN/.moodle-publish.json`.

  `--dry-run` stops before saving. The first real run is on a hidden test assignment, checking that the test student received no notification.
- **A hard rule in code.** `grader/moodle/` has a single `submitGradingForm()` used for every write. It always sets `sendstudentnotifications=0`, and it refuses to submit any form other than quick grading. Downloading and browsing never notify anyone.

### 8. GUI (adapted from the sibling)
- **Exercise steps:** מודל: הורדת הגשות → הכנה → בדיקה → רשימה להזנה במודל / פרסום למודל (Moodle: download submissions → prepare → grade → list for entering in Moodle / publish to Moodle).
- **Grades tab, per submission:**
  - the PDF viewer + ERD images
  - the SQL as it was run, with repairs/transpilation highlighted
  - SQL Server errors
  - for queries, expected vs. actual rows with differences marked
  - AI suggestions with quote, page, accept/reject, and "accept all"
- **Pairs page** (adapted from the roster page): members, unmatched students, merges.
- **Settings:** Moodle credentials and session status, course/assignment mapping, SQL Server container status, `claude` CLI availability.

## Milestones
1. **Foundation (lean):** copy and strip the sibling; section caps + suggested flags; docker SQL Server; AI runner. Self-tests pass.
2. **Ingestion:** reads the current folder layout + `manual-submissions/`, unpack/convert/text/OCR, AI extract, pairs/merges, procedure notes. Runs on all 34 real Ex1 folders.
3. **Ex1 grading:** reference schema + model (signed off), comments v1 (adjusted by the user), DDL runner + catalog checks + dialect fallback, AI review, GUI panels, the "list for entering in Moodle" page. **The user grades Ex1 and types the grades into Moodle's quick grading, with notifications off.**
4. **Ex2 engine (by about 16.12):** schema from the accepted-changes `.doc`, fixed reference queries, probe data, comparator, own-schema detection, GUI result diff.
5. **Moodle automation:** login/discover/fetch/publish + dry-run, tested on a hidden test assignment.
6. **Ex3** (reuse 4), **Ex4** (AI review only).

## Verification
- **`npm run selftest`** (Playwright selftest project; network blocked; AI and Moodle faked):
  - **Ex1:** the reference DDL earns 100. Mutated DDL (PK removed, CHECK removed, `nvarchar(max)` everywhere) gives the exact expected comment set. MySQL `AUTO_INCREMENT`/`ENUM` and Postgres `SERIAL` versions lose no points.
  - **Ex2:** the reference queries earn 100. Mutations (DISTINCT removed, inner instead of outer join, missing ORDER BY, wrong date window) hit their probes. `LIMIT`/`NOW()`/MySQL `DATEDIFF` versions earn full points. Own-schema table names give `OWN_SCHEMA`.
  - **Manual submissions:** a manual folder replaces a Moodle student's files, adds a new submission, and gets the "הוגש ידנית" note.
  - **GUI:** starts on 5180, and gives a clear error when the port is taken.
  - **Unit tests** for `cleanText`, the ID check digit, the verbatim-span verification, `applyEdits` with suggestions, section caps, worksheet CSV parsing (Hebrew, quotes, line breaks), and the entries (both partners, both courses).
  - **No notifications** (fake Moodle quick-grading page): every POST carries `sendstudentnotifications=0`. The publisher aborts when the field can't be set. `submitGradingForm()` refuses the worksheet-upload and single-grade forms.
- **Real Ex1 run:**
  - every folder produces a submission
  - the two partners who uploaded the same file are merged
  - the screenshot-only DDL goes through OCR + review
  - the extensionless docx gets the "not PDF" note
  - solo/trio cases are noted
- **Moodle:**
  - Ex1's hand entry is checked on one student first: the grade and feedback appear, and no notification went out
  - `fetch` reproduces the current folder layout exactly
  - `publish --dry-run` shows the expected diff and saves nothing
  - the first real automated publish goes to a hidden test assignment, and the test student gets no notification
- `npx tsc --noEmit` is clean.

## Needed from the user during the build
- Sign-off on Ex1 `schema.sql` + `model.ts`, and adjustments to the drafted comment points, including `OWN_SCHEMA`'s points for Ex2.
- Feedback types in each assignment (סוגי משוב): **"הזנת ציונים בגיליון־אלקטרוני (לא־מקוון)"** + **"הערות למשוב"**. Confirmed on in both courses' Ex1 assignments: both worksheets downloaded and both have the "הערות למשוב" column.
- Downloading the Ex1 worksheet CSVs of both courses into `exercises/ex1/moodle/` (Moodle: הגשות → "Download grading worksheet"). This only reads, so it is safe; never use *Upload* grading worksheet.
- Safety net: in each assignment's settings → Notifications, set the "Notify students" default to **No**. Quick grading then starts at No even before the checker forces it.
- A hidden test assignment before milestone 5. `MOODLE_USERNAME`/`MOODLE_PASSWORD` in `.env`.
- Confirming the Ex2 reference answers and accepted interpretations.
