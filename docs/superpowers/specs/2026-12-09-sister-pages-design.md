# Pages from the sister checker: schedule, groups, group, submissions

## Intent

The grader also runs the sister project (`Assignment_Checker`, the web-course checker). Its GUI has pages this one
lacks: לוח זמנים (`#/schedule`), קבוצות (`#/groups`), a group page (`#/groups/<group>`) and a submissions tab in each
exercise. The grader wants the same set of pages here, so both tools navigate alike, "even if they stay empty for the
meanwhile".

Of three ways offered, the grader chose **filling the pages from data this project already has** (the Moodle downloads
and worksheets, the members, the results with the hand edits), leaving only the schedule empty, because no schedule
data exists here.

## Goals

- The top navigation matches the sister's order: תרגילים, לוח זמנים, קבוצות, הגדרות.
- **לוח זמנים** (`#/schedule`): the page exists and says that there is no schedule yet.
- **קבוצות** (`#/groups`): the groups that submitted, as cards with a search box, plus the students in the Moodle
  worksheets who submitted nothing.
- **Group page** (`#/groups/<participantId>`): one group across the exercises. It shows a block per registered
  exercise with what came in, the grade and links into the grades tab.
- **הגשות** exercise tab (`#/ex/<ex>/submissions`): one row per submission of the exercise, linking to the group page
  and the grades tab.
- All four pages are read-only and refresh on the server's `changed` events, like the Moodle tab.

## Non-goals

These are sister features that depend on mail, a course roster file or a schedule file, none of which exist here:
- mail records, the "assigned by" column, earlier mails, mail-group fixes;
- `groups.xlsx` import and the roster editor;
- the schedule editor and `exercises/schedule.md`;
- the group page's fix forms: group-members.json and the manual zip upload.

Editing members stays in the grades tab's submission panel (`gui/client/grades/submission-panel.ts`).

## Anti-goals

- A second place that edits members, or a stored group list (`groups.json`, a roster file). Either would drift from
  `pairs.json` and the Moodle worksheets. Groups are always derived on read.
- Anything that talks to Moodle or reaches students.
- Showing a roster student's email or Moodle status to a page. Only `rosterName` fields (`participantId`, `name`,
  `dept`) leave the server, as the grades tab's roster route does today.
- Changing the existing pages. The tablet app (`?app=1`) still opens and follows the grades tab's document view; these
  pages don't broadcast focus.

## Constraints

- These hard rules from `CLAUDE.md` still apply:
  - Text the grader sees is in Hebrew; code comments are in English.
  - Data paths come only from `grader/paths.ts`.
  - No new npm dependencies.
  - Student data stays git-ignored.
- The routes are `GET` only, so `checkRequest` needs no change.
- Self-tests use a temp data root (`gui/test-fixtures.ts` `makeDataRoot`, `gui/test-server.ts`).

## Approaches

1. **Placeholders only.** All four pages exist with an empty-state line and no API. Cheapest, but the grader chose
   against it.
2. **Derived, read-only (chosen).** The server derives the rows on each request from `manifest.json`, the Moodle
   worksheets (`loadRoster`), `results.json` and `grade-edits.json` (`applyEdits`). Nothing new is stored. The schedule
   alone stays empty.
3. **Full port with a stored roster.** A groups file plus the sister's editors. This needs a stable group name the
   course doesn't give (Moodle pairs are per assignment), and it duplicates the members editor. Rejected.

## What a group is (my call, to be corrected)

Moodle has no group names: a submission belongs to whoever uploaded it, and `pairs.json` plus the worksheets give its
members.

**Moodle's participant ID belongs to one assignment, not to the student.** Moodle numbers each student anew for each
assignment (its `assign_user_mapping` table). The number in the worksheet and in the download's folder names is that
per-assignment ID, so the same student will have a different number in ex2. The numbers are unique across the whole
site, so one number still names one student in one exercise.

- **A group is the set of students who handed in one submission together.**
- **A student is recognised across exercises by department plus the worksheet's full name** (a `student key`). Only
  matched members have one.
  - If two worksheet rows of one exercise share a department and name, that name is ambiguous in that exercise. Its
    block on the group page says "לא ניתן לזהות: יש בתרגיל כמה סטודנטים בשם הזה" instead of guessing.
  - Unmatched members have no key and are not joined across exercises.
- **The page key is one member's participant ID in one exercise:** `#/groups/<participantId>`.
  - The server finds the exercise whose worksheets or manifest contain that number, taking the first in registry
    order should two ever do, and from it the student key.
  - For a Moodle submission, the uploader's participant ID is also the submission ID, so the number is the one the
    grades tab shows. Today all 33 ex1 submissions have the uploader as their ID.
- **The group page is "the group of this student".** It has a block per registered exercise, showing the
  submission(s) of that exercise whose matched members include the student key.
  - If pairs change between exercises, each block lists its own members. A block whose student keys differ from the
    **current** group gets the tag "חברים שונים מהקבוצה הנוכחית".
  - The current group is the student's submission in the latest exercise, in registry order, in which they
    submitted. If there are two submissions there, the first in manifest order is used.
- **On the groups page, one card per distinct set of student keys** across all exercises' submissions.
  - The card links to `#/groups/<the smallest participant ID of its members in the latest exercise where the set
    appears>`. Any member's number opens the same history.
  - The card lists the exercises it appears in.
  - With stable pairs that is one card per pair. A student who changed partner appears on two cards.
- **Members missing from the Moodle worksheets** (`matched: false`, 3 of them in ex1 today) are shown by name with
  "לא נמצא ברשימת Moodle". They are not part of the key.
  - A submission with no matched member at all (none today) gets a card with no group link. Its link goes to its
    grades-tab entry instead.
- **Cost if wrong:** this only shapes the URL, the headers and the join. Nothing is stored, so changing the rule later
  rewrites one server function. Only ex1 exists today, so the cross-exercise join can be tested only with test data
  until ex2 is graded.

## The pages

### Navigation (`gui/client/main.ts`)

`NAV` gains `schedule` and `groups` between תרגילים and הגדרות. `Section` gains both. There are three new routes:
`/schedule`, `/groups` and `/groups/:group`.

### לוח זמנים: `gui/client/pages/schedule.ts`

```
לוח זמנים
עדיין אין לוח זמנים לקורס. תאריכי הפרסום וההגשה של התרגילים יופיעו כאן.
```

There is no API.

### קבוצות: `gui/client/pages/groups.ts`

```
קבוצות
[ חיפוש לפי שם, מספר משתתף או ת״ז           ]
┌──────────────────────────┐ ┌──────────────────────────┐
│ ישראל ישראלי · דנה כהן   │ │ …                        │
│ 304933 · 304940          │ │                          │
│ מדעי המחשב · ex1         │ │                          │
└──────────────────────────┘ └──────────────────────────┘
לא הגישו אף תרגיל (4)
 • שם · מדעי המחשב · 305001
```

- Cards (`.cards` / `.card`). The heading is the members' names and links to the group page. Below it come the
  participant IDs, the department(s) and the exercises the group appears in.
- One search box, kept across redraws so typing isn't interrupted (as in the sister). It filters on names, participant
  IDs and the ID numbers found in the PDFs (`Member.idNumber`).
- "לא הגישו אף תרגיל" lists the students of the union of every exercise's worksheets who are in no submission's
  matched members. Each shows name, department and participant ID.
- Empty state: "אין עדיין הגשות. צריך להריץ את שלב ההכנה בתרגיל."

### Group page: `gui/client/pages/group.ts`

```
ישראל ישראלי · דנה כהן
חזרה לקבוצות
┌ מטלה 1 – ERD, נרמול ו-DDL (Track The Move) ───────── 92 ┐
│ חברי הקבוצה בתרגיל: ישראל ישראלי, דנה כהן               │
│ הוגש 01/12/26 23:10  [הוגש באיחור] [הגשה ידנית]          │
│ • ההגשה לא הוגשה כקובץ PDF כנדרש                         │
│ 12. חסר מפתח זר בטבלה X (−4)                              │
│ [עריכה בציונים] [בדיקה על הקובץ] [פתיחת ה-PDF]            │
└──────────────────────────────────────────────────────────┘
```

- The heading is the current group's names. The route parameter must be a participant ID of a student in some
  submission or worksheet, otherwise the page shows "אין קבוצה כזו".
- One block per registered exercise, in registry order:
  - **Grade badge.**
    - The number: `gradeOf` on the result after `applyEdits`, the same as the Moodle list. It shows whenever
      `gradeOf` gives one, whether or not the result still has things to review.
    - "טרם נבדק": a submission exists but has no result, or `gradeOf` gives none.
    - "לא הוגש": no submission of that exercise contains the student.
  - **Members**, with the "differs" tag described above.
  - **"הוגש <date>"**: the latest `submittedAt` among the uploaders' worksheet rows (`RosterStudent.submittedAt`).
    Only that date leaves the server, never the row's status or email.
    - A manual folder named with a participant ID replaces that Moodle entry and keeps its uploader, so it has a date.
    - A manual folder named with an ID number (`m<digits>`) has no uploader, so it has no date.
    - Tags: "הוגש באיחור" (the manifest's `LATE` note) and "הגשה ידנית" (`manual`).
  - **Other procedure notes** as Hebrew text (`PROCEDURE_C`), and the result's current flags as `no. text (−points)`.
    Pending AI suggestions are never shown here.
  - **Links:**
    - "עריכה בציונים" → `#/ex/<ex>/grades/<subId>`;
    - "בדיקה על הקובץ" → `#/ex/<ex>/grades/<subId>/doc`, when `main.pdf` exists;
    - "פתיחת ה-PDF" (the existing file route).
- Two submissions of one exercise containing the student (Moodle's "in two groups" case) give two blocks under that
  exercise.

### הגשות tab: `gui/client/pages/submissions.ts`

`EXERCISE_TABS` becomes: שלבים, ציונים, **הגשות**, רשימה להזנה במודל, דוחות.

```
קבוצה   חברים                  מחלקה        הוגש            חריגות מהנוהל        קבצים  ציון
304933  ישראל ישראלי, דנה כהן   מדעי המחשב   01/12/26 23:10  [באיחור] לא PDF       2      92   ציונים
```

- One row per manifest submission. "קבוצה" is the submission ID, linking to the group page by the first matched
  member; it is plain text when there is none.
- The other columns are the members (unmatched ones marked), the department, the date with the late tag, the other
  procedure notes, the file count with the manual tag, the grade (as above) and a "ציונים" link.
- Empty state: "אין עדיין הגשות לתרגיל. צריך להריץ את שלב ההכנה."

## Server

- **`gui/groups.ts`** derives everything on read:
  - `submissionRows(ex)`: one row per submission, with members, dept, submittedAt, late, notes (texts), file count,
    pdf, grade and status.
  - `groupsList()`: the cards plus the students without a submission.
  - `groupDetail(participantId)`: the blocks, or `undefined`.
  - It reuses `loadManifest`, `loadRoster` + `rosterName`, `readRawResults`, `applyEdits` / `loadEdits`, `gradeOf` and
    `PROCEDURE_C`, the way `grader/moodle/entries.ts` does.
- **`gui/shared/groups.ts`**: the response types, shared by the server and the client.
- **`gui/api/groups.ts`**, registered in `gui/server.ts`:
  - `GET /api/groups` → `{ groups, without }`;
  - `GET /api/groups/:participantId` → the detail, or 404 "אין קבוצה כזו" (the parameter is checked against
    `/^\d{3,9}$/` first);
  - `GET /api/exercises/:ex/submissions` → `{ rows }`. This is a new list route next to the existing
    `…/submissions/:id`.
- No new events: the pages reload on any `changed` event. Only the groups page has a field, its search box. A reload
  redraws the cards under the box and never replaces the box itself.
- ID numbers found in the PDFs (`Member.idNumber`) go to the client for the search. The grades tab already sends them
  (`results.json` `idNumbers`, the submission panel's members).

## Tests

The self-tests use a temp data root built from `makeDataRoot` and `addSubmission`, with a worksheet CSV.

**API**
- The submissions rows carry the members, the late tag, the notes as text, and the grade with edits applied.
- The groups list dedupes a pair seen in two exercises under different participant IDs (same department and names),
  and lists a worksheet student without a submission under `without`.
- The detail joins a student across two exercises by department and name. It gives "לא הוגש" for an exercise without
  their submission, and "לא ניתן לזהות" when the name appears twice in that exercise's worksheets.
- A manual `m<digits>` submission has no date.
- An unknown ID → 404; a malformed ID → 404.
- No roster email or status appears in any response.

**UI**
- The navigation has the four links in order.
- The schedule page shows its empty line.
- The groups search narrows the cards and keeps focus across a `changed` redraw.
- The group page shows the grade and the grades-tab link.
- The submissions tab's row links to the group page.
- The existing UI tests stay green.

## Left to the builder

- Sorting:
  - groups by the first member's name (Hebrew collator);
  - submission rows by department, then ID;
  - "without" by name.
- CSS reuses `.cards`, `.card`, `.table`, `.tag` and `.placeholder`. Add new classes only where those don't fit.
- How the date is formatted: Asia/Jerusalem, short date and time, as in the sister.
