# Ex2 sign-off: reference queries, test data and comments

Grading uses what this page lists. Please check each part and mark any change you want. Nothing is frozen yet: once
you sign off, `exercises/ex2/comments/v1.ts` is frozen with a CHANGELOG entry.

Ex2 is the brief as updated on Dec 8 (`exercises/ex2/מטלה 2.pdf`): five questions on Ex1's solution, 20 points each.
Question 1 has three parts (א, ב, ג). Questions 6 and 7 were removed, and questions 2 and 4 no longer ask for sorting.
How the grader works is in `docs/superpowers/specs/2026-12-15-query-exercises-design.md`; this page is what you sign.

## 1. Reference queries (`exercises/ex2/reference/queries.sql`)

Source: the course staff's solution (`פתרון מטלה 2.doc`). Every answer runs on Ex1's reference schema
(`exercises/ex1/reference/schema.sql`, not copied) with the test data of §2, and its result is compared with these
queries' results.

Fixes:

1. **1א compares the event with the trip's `EndDate`.** The document compares `eventDateTime` with itself
   (`eventDateTime not between startDate and eventDateTime`), so it never finds an event after the trip ended.
2. **1ב returns the four columns the brief asks for**, with the sensor's production date (`producationDate`) as
   "תאריך הייצור". The document adds the vehicle's `manufactureYear`; as an extra column it still matches. Returning
   the vehicle's year in place of the sensor's date is a variant (below).
3. **Q2 returns the fleet's number and district.** The brief asks for its name too, but the fleet has no name column;
   the document adds `establishDate` in its place. The reference leaves it out: an extra column costs nothing anyway
   (§3), and the review prompt accepts the date as the "name".
4. **Q3 returns the driver's license type**, as the brief asks. The document leaves it out.

Variants: a variant is another reading of the brief that is correct too. An answer that matches any of them matches.

| Question | Variant | Why |
|---|---|---|
| 1ב | the vehicle's `manufactureYear` instead of the sensor's production date | "תאריך הייצור" can be read as the vehicle's |
| 3 | first and last name as two columns | the brief says "שם מלא" but doesn't say one column |

What the comparison already accepts, with no variant needed:
- **Column order and names.** Each of the student's columns is matched to a reference column by its values, so
  aliases and order don't matter. An extra column is shown but still matches.
- **Row order.** Rows are compared as a multiset, so ORDER BY never matters (no question asks for sorting since the
  Dec 8 update).
- **Formatting.** Padding is trimmed, numbers are rounded to 6 decimals in any type, and a date with no time equals
  the same date with a zero time.
- **Other ways to write the same thing:** `NOT EXISTS` or `NOT IN` instead of a LEFT JOIN with `IS NULL`, `DATEADD`
  instead of `DATEDIFF(month)`, `BETWEEN` or two comparisons, `JOIN … ON` or a comma join with WHERE. They return the
  same rows on the test data. Only Q5 asks for a particular construct (§4).

**For you to decide:** both readings of 1ב (the sensor's production date and the vehicle's year) count as correct.
If only one should, delete the other variant.

## 2. Test data (`exercises/ex2/reference/data.sql`)

Written by hand. Each row has a comment naming the edge case it is for. The cases come from mistakes seen in the
submissions. Dates that a question measures from today are relative to `GETDATE()`. The data stays clear of the
zones where two valid readings of the brief disagree:
- Assignments are 1–4 months old, or a year and more; never 5–8 months. "The last half year" by `DATEDIFF(month)`,
  by `DATEADD` or as 180–184 days then agree.
- Every driver's birthday is the day of the run, and the ages are multiples of 4, so age by `DATEDIFF(year)`, the exact
  age and days / 365 (or 365.25) agree on any date. (Until Dec 23 the birthdays were on January 1st: §9.)
- No speed limit is 0, so a ratio of speeds never divides by zero.
- The one driver with license A is assigned to a vehicle that needs B (added Dec 23, §9). A driver with A alone may not
  drive it in any reading, so the row is in the result whichever way the licenses are ranked.
- No section number is 0. `sectionNo` is tinyint, and `S2.sectionNo - 1` would overflow below 0. One student's way
  of writing it, `S2.sectionNo - S1.sectionNo = 1`, overflows on the reference data too: the self-test uses
  `S1.sectionNo = S2.sectionNo - 1`.

| Question | Rows the reference returns | Edge cases in the data |
|---|---|---|
| 1א | 3 | an event before the trip started; an event after it ended (checking only the start loses it); an open trip (`EndDate` NULL) with an event before it started (in) and one after (out); an event exactly when the trip started or ended (out; in with `<=`) |
| 1ב | 2 | installed the year before the vehicle was made (in); installed in the same year (out; in with `<=`); installed later (out) |
| 1ג | 3 | equal license types (out); drivers with a higher license than needed (out; in with `<>`); two drivers below a vehicle that needs D (in); a driver with A on a vehicle that needs B (in; a ranking of B, C and D alone loses it) |
| 2 | 2 | a vehicle assigned twice (returned once only with DISTINCT); made in 2019 (out); exactly 5 seats (out); never assigned (out) |
| 3 | 3 | an assignment with no trip while its vehicle has a trip by another driver (joining the trip on the plate alone loses it); one with no trip while its driver has a trip on another vehicle (joining on the driver alone loses it); assignments two years, a year and ten months old (out); an assignment whose only trip is still under way (out; `EndDate IS NULL` returns it) |
| 4 | 2 | exactly 1.5 times (in; an integer ratio `60 / 40 = 1` loses it); sections not consecutive (out, also 2 times apart); consecutive numbers on different roads (out) |
| 5 | 2 | a fleet with no vehicles (a LEFT JOIN from the fleet returns it); vehicles with and without assignments; an assignment with no date (`IS NULL` on `associationDate`, which may be NULL, returns its vehicle; added Dec 17, §7) |

## 3. How an answer is run

- **The answers.** The AI copies each answer from the PDF character for character (`ai/extract.md`), and the copy is
  checked against the PDF's text, as in Ex1. An answer not found in the text, or read from a screenshot by OCR, runs
  but never deducts automatically: you get a review reason.
- **One sandbox per submission**: Ex1's schema, the test data and the reference queries. Each answer runs in its own
  session, inside a transaction that is rolled back afterwards, so a student's INSERT, UPDATE or DELETE never
  changes what the next answer sees. An answer that commits or rolls back on its own gets a review reason. Only GO
  lines split an answer; `USE` and `CREATE DATABASE` are dropped. A statement stops after 10 seconds (a review
  reason).
- **Names.** Students often wrote the queries on their own Ex1 database. When SQL Server rejects a name (errors 207 and
  208), it is renamed and the answer runs again:
  - first by the AI's name map (the student's table or column → the reference's, read from the query and the
    student's DDL);
  - else by the closest reference name: the same normalising as Ex1's table names, then the one name within 1 edit
    (names up to 7 letters; 2 edits for longer names; none for names up to 4 letters) among the query's tables. Two
    names at the same distance leave it unresolved.

  A rename never costs points. Every rename is listed in the grades tab, next to the query. A name the reference
  schema has no counterpart for (a fleet's name) stays unresolved; the AI then classifies the failure as
  "a name not in the reference schema", which deducts nothing.
- **Another dialect.** An answer that fails is translated from MySQL, PostgreSQL, Oracle or SQLite, as in Ex1
  (`LIMIT`, `||`, …). If the translation runs, it counts, with OTHER_DIALECT (0 points).
- **The result** is compared with every variant of the reference. The grades tab shows "תואם לפתרון", or what is
  missing or extra (rows, columns, duplicates) with up to 10 sample rows. **A result that differs never deducts by
  itself:** the AI reads the difference and the query, and suggests the comment for it.

## 4. Comments table (`exercises/ex2/comments/v1.ts`, draft)

Each question is a section capped at 20 points. `auto` comments come from the run; `ai` comments are AI suggestions
and count only after you accept them. The comments are made per question from one list of kinds
(`grader/queries/comments.ts`). Question 1's comments count per part: each part can deduct once, capped at the
question's 20 points. Every deduction is 1 point (Dec 17, the grader's decision), per part in question 1 (at most 3).
Procedure comments (101 and up) are shared by all exercises.

What deducts automatically, and only on the student's own text (verbatim in the PDF, not OCR):
- **MISSING:** the AI extract found no answer to the question. Without the AI, it is a review reason instead.
- **ERROR:** the answer fails in SQL Server, and the AI classifies the failure as the student's error (not a PDF
  artifact, another dialect or a name the reference schema lacks). The AI's note on what is wrong goes into the
  comment's detail.
- **FORBIDDEN:** a view, a temporary table (`#t`, `SELECT … INTO`, a table variable), against the brief's "ללא שימוש
  בתצפיות (views) או בטבלאות זמניות".
- **Q5_NO_OUTER_JOIN:** Q5 asks for an outer join; `NOT EXISTS`, `NOT IN` or `EXCEPT` get the right rows but this
  comment.

| No. | Key | Points | Section | By | Text |
|---|---|---|---|---|---|
| 1 | `Q1_MISSING` | 1 per part, max 3 | שאלה 1 (q1) | auto | שאלה 1 – לא הוגשה תשובה |
| 2 | `Q1_ERROR` | 1 per part, max 3 | שאלה 1 (q1) | auto | שאלה 1 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 3 | `Q1_FORBIDDEN` | 1 per part, max 3 | שאלה 1 (q1) | auto | שאלה 1 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 4 | `Q1_COLUMNS` | 1 per part, max 3 | שאלה 1 (q1) | ai | שאלה 1 – עמודות חסרות או שגויות בפלט |
| 5 | `Q1_DUPLICATES` | 1 per part, max 3 | שאלה 1 (q1) | ai | שאלה 1 – שורות כפולות בתוצאה |
| 6 | `Q1_CONDITION` | 1 per part, max 3 | שאלה 1 (q1) | ai | שאלה 1 – תנאי סינון שגוי או חסר |
| 7 | `Q1_JOIN` | 1 per part, max 3 | שאלה 1 (q1) | ai | שאלה 1 – צירוף שגוי או חסר בין הטבלאות |
| 8 | `Q1_LOGIC` | 1 per part, max 3 | שאלה 1 (q1) | ai | שאלה 1 – השאילתה אינה מחזירה את הנדרש |
| 9 | `Q2_MISSING` | 1 | שאלה 2 (q2) | auto | שאלה 2 – לא הוגשה תשובה |
| 10 | `Q2_ERROR` | 1 | שאלה 2 (q2) | auto | שאלה 2 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 11 | `Q2_FORBIDDEN` | 1 | שאלה 2 (q2) | auto | שאלה 2 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 12 | `Q2_COLUMNS` | 1 | שאלה 2 (q2) | ai | שאלה 2 – עמודות חסרות או שגויות בפלט |
| 13 | `Q2_DUPLICATES` | 1 | שאלה 2 (q2) | ai | שאלה 2 – שורות כפולות בתוצאה |
| 14 | `Q2_CONDITION` | 1 | שאלה 2 (q2) | ai | שאלה 2 – תנאי סינון שגוי או חסר |
| 15 | `Q2_JOIN` | 1 | שאלה 2 (q2) | ai | שאלה 2 – צירוף שגוי או חסר בין הטבלאות |
| 16 | `Q2_LOGIC` | 1 | שאלה 2 (q2) | ai | שאלה 2 – השאילתה אינה מחזירה את הנדרש |
| 17 | `Q3_MISSING` | 1 | שאלה 3 (q3) | auto | שאלה 3 – לא הוגשה תשובה |
| 18 | `Q3_ERROR` | 1 | שאלה 3 (q3) | auto | שאלה 3 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 19 | `Q3_FORBIDDEN` | 1 | שאלה 3 (q3) | auto | שאלה 3 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 20 | `Q3_COLUMNS` | 1 | שאלה 3 (q3) | ai | שאלה 3 – עמודות חסרות או שגויות בפלט |
| 21 | `Q3_DUPLICATES` | 1 | שאלה 3 (q3) | ai | שאלה 3 – שורות כפולות בתוצאה |
| 22 | `Q3_CONDITION` | 1 | שאלה 3 (q3) | ai | שאלה 3 – תנאי סינון שגוי או חסר |
| 23 | `Q3_JOIN` | 1 | שאלה 3 (q3) | ai | שאלה 3 – צירוף שגוי או חסר בין הטבלאות |
| 24 | `Q3_LOGIC` | 1 | שאלה 3 (q3) | ai | שאלה 3 – השאילתה אינה מחזירה את הנדרש |
| 25 | `Q4_MISSING` | 1 | שאלה 4 (q4) | auto | שאלה 4 – לא הוגשה תשובה |
| 26 | `Q4_ERROR` | 1 | שאלה 4 (q4) | auto | שאלה 4 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 27 | `Q4_FORBIDDEN` | 1 | שאלה 4 (q4) | auto | שאלה 4 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 28 | `Q4_COLUMNS` | 1 | שאלה 4 (q4) | ai | שאלה 4 – עמודות חסרות או שגויות בפלט |
| 29 | `Q4_DUPLICATES` | 1 | שאלה 4 (q4) | ai | שאלה 4 – שורות כפולות בתוצאה |
| 30 | `Q4_CONDITION` | 1 | שאלה 4 (q4) | ai | שאלה 4 – תנאי סינון שגוי או חסר |
| 31 | `Q4_JOIN` | 1 | שאלה 4 (q4) | ai | שאלה 4 – צירוף שגוי או חסר בין הטבלאות |
| 32 | `Q4_LOGIC` | 1 | שאלה 4 (q4) | ai | שאלה 4 – השאילתה אינה מחזירה את הנדרש |
| 33 | `Q5_MISSING` | 1 | שאלה 5 (q5) | auto | שאלה 5 – לא הוגשה תשובה |
| 34 | `Q5_ERROR` | 1 | שאלה 5 (q5) | auto | שאלה 5 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 35 | `Q5_FORBIDDEN` | 1 | שאלה 5 (q5) | auto | שאלה 5 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 36 | `Q5_COLUMNS` | 1 | שאלה 5 (q5) | ai | שאלה 5 – עמודות חסרות או שגויות בפלט |
| 37 | `Q5_DUPLICATES` | 1 | שאלה 5 (q5) | ai | שאלה 5 – שורות כפולות בתוצאה |
| 38 | `Q5_CONDITION` | 1 | שאלה 5 (q5) | ai | שאלה 5 – תנאי סינון שגוי או חסר |
| 39 | `Q5_JOIN` | 1 | שאלה 5 (q5) | ai | שאלה 5 – צירוף שגוי או חסר בין הטבלאות |
| 40 | `Q5_LOGIC` | 1 | שאלה 5 (q5) | ai | שאלה 5 – השאילתה אינה מחזירה את הנדרש |
| 41 | `Q5_NO_OUTER_JOIN` | 1 | שאלה 5 (q5) | auto | שאלה 5 – לא נעשה שימוש בצירוף חיצוני (OUTER JOIN) כנדרש |
| 42 | `OTHER_DIALECT` | 0 | – | auto | נכתב בתחביר של מערכת אחרת – התקבל ללא הורדת נקודות |
| 43 | `OCR_SOURCE` | 0 | – | auto | השאילתות הוגשו כתמונה – נבדקו ידנית |

**Decided (Dec 17):** every deduction is 1 point, a missing answer and `Q5_NO_OUTER_JOIN` included; question 1
counts 1 per part.

## 5. The fact sheet (`exercises/ex2/reference/facts.json`)

`npm run facts -- ex2` built it once, with the AI, from the brief, the staff's solution, `queries.sql` and the
schema: 40 facts, per question, of the kinds columns, tables, join, condition, distinct and construct. Each names the
comment that applies when the fact is missing or wrong. It already holds the fixes of §1 (1א's `EndDate`, Q2's fleet
number and district, Q3's license type).

- **Read it before grading.** Edit it by hand to fix or add a fact. `npm run facts -- ex2` never overwrites it;
  `--force` builds it again and loses your edits.
- After a change, run `npm run grade -- ex2`: every submission is reviewed again (one Opus call each).
- The document view's comments pane shows each submission's checklist, by question.

## 6. What the first run showed (December 15, 19 submissions, before the deadline)

The 19 submissions in `הגשות/` (7 from הנדסת מחשבים, 12 from מדעי המחשב) answer every question: 133 answers, none
missing. A full run makes 38 AI calls (an extract and a review each) and takes about 7 minutes. A re-run reviews only
the submissions whose run changed.

- **Results.** 128 answers return the staff's rows. Two failed and three differ:
  - One group wrote the queries on their own Ex1 database (`DrivingEvent`, `Plate`, `FleetID`, …). The AI's name map
    renamed every name, and five answers match. Q2 (`FleetName`) and Q3 (`d.Age`) fail on a column the reference
    schema doesn't have: classified "a name not in the reference schema", no deduction. The review adds that `Age` may
    be the student's mistake (the age should be computed from the birth date): yours to decide.
  - One Q3 returns an assignment that had a trip: the AI suggests `Q3_CONDITION` (no `tripNo IS NULL`).
  - Another Q3 lacks the license type, the age and the vehicle's year: `Q3_COLUMNS`.
  - One Q4 lacks the speed difference: `Q4_COLUMNS`.
- **Automatic comments.** `Q5_NO_OUTER_JOIN` once (Q5 with EXCEPT). `OCR_SOURCE` once (Q2–Q4 are screenshots). No
  ERROR, MISSING or FORBIDDEN.
- **A judgment call** (decided on Dec 17, §7: 180 days is accepted). One group checks the half year as
  `DATEDIFF(DAY, …) <= 180`. Its rows match (the test data has
  no assignment 5–8 months old), and the AI suggests `Q3_CONDITION` while calling it marginal (2–3 days).
- **Renames.** Several groups wrote `fleetNo` for the vehicle's `fleeNo` and `productionDate` for `producationDate`
  (Ex1's typos); they ran renamed and match. Each rename is listed next to the query.
- **Copies not found in the PDF text.** 6 of 133 answers, each a review reason with no automatic deduction: three OCR
  answers, a word pdftotext split in two, a `;` pdftotext put in the middle of a line, and one real change by the AI,
  which the check caught: it wrote `fleetNo` for the student's `fleeNo`.
  The first run had 22: pdftotext's handling of right-to-left documents moved a line's last `,` `;` `)` to the line's
  start, put zero-width spaces for spaces, and joined a query's closing `)` with the Hebrew text after it. The check
  now allows for these (`grader/ai/verbatim.ts`; the same check serves Ex1, see the note in `docs/signoff/ex1.md`).
- **Groups.** GROUP_SIZE (0 points, a review reason, the tag "ביחיד ללא אישור") on three groups: two students alone and
  one group of three. Two groups of three and three students alone attached the lecturer's approval (tag "ביחיד" for
  those alone). The Dec 14 rule was posted to 350011 (מדעי המחשב) only; one of the unapproved solo submissions is from
  הנדסת מחשבים. Filter the grades tab by the tags to find them.
- **Members.** Without the worksheets, every name is a review reason ("לא זוהה ברשימת המודל"), so every group needs
  manual review, and a group whose PDF names are in English also lists the uploader's Hebrew folder name: three names
  for two students. (Dec 17: the worksheets matched the Hebrew names, but a name written only in English still matches
  no one: §7.)

## 7. What the final run showed (December 17, 33 submissions, after the deadline)

`npm run fetch -- ex2` ran on Dec 17, 11 minutes after the deadline, and brought both courses' submissions and
worksheets: 33 submissions (23 from מדעי המחשב, 10 from הנדסת מחשבים). 14 are new since §6: 11 that came in after
the Dec 15 evening fetch, and 3 that that fetch brought but no run graded. None is late. Every submission answers every
question: 231 answers, none missing. The run for the new submissions took 6½ minutes (29 AI calls). The run after
the changes below took as long: it reviewed everyone again (33 calls).

- **Results.** 222 answers return the staff's rows. 2 fail and 7 differ:
  - 344680's Q2 and Q3 fail on `FleetName` and `Age` (§6), classified as "a name not in the reference schema".
  - Columns missing, so the AI suggests `COLUMNS`: Q4 and Q5 of 339399, Q2 of 344689, Q3 of 344705, Q4 of 344709.
  - 339403's Q3 has no `tripNo IS NULL`: `Q3_CONDITION`.
  - 344689's Q5 tests `associationDate IS NULL` after the outer join: `Q5_CONDITION` (the new test row, item 2
    below).
- **Automatic comments.**
  - `Q5_NO_OUTER_JOIN` once, `OCR_SOURCE` once.
  - GROUP_SIZE on four groups: three students alone and one group of three.
  - No ERROR, MISSING or FORBIDDEN.
- **AI suggestions.** 8, on 5 submissions; the other 28 have none.
- **Renames.** As in §6, plus two find-and-replace slips in the students' text, renamed by the AI's name map at no
  cost: `licenseNumberlicensePlate` in every query of 344702, and `tblSectionInRoadtblSectionOfRoad` in 344706. These
  names would fail on the students' own databases too. The grades tab lists them; whether they cost anything is
  yours.
- **Copies not found in the PDF text.** 8 of 231. Each gets a review reason and no automatic deduction, and all 8
  return the staff's rows:
  - three OCR answers (344693);
  - a word that pdftotext split ("manufa cturerName");
  - a `;` in the middle of a line;
  - a `(` that a right-to-left paragraph moved and mirrored (`) AND EXISTS` for `AND EXISTS (`), twice in 344706;
  - the AI's one real change, which the check caught: `fleetNo` for the student's `fleeNo` (344682 Q2).
- **Members.** The worksheets matched every Hebrew name of a student they list. Four groups have a member that can't be placed,
  so the publisher holds them until you set their members in the members editor (Moodle tab):
  - 344683, 344693 and 344695 write the names only in English. In 344695 it is the uploader's own name (a solo
    submission). The worksheets have no ID numbers or emails, so an English name can't be matched safely.
  - One group of three (344690) names a student who is in neither worksheet.

  Four more names match only in part (Moodle adds a middle name). Each gets a review reason; their groups are not
  held.

**For you to decide** (changed after the Dec 17 run unless marked; strike what you disagree with):

1. **The half year as 180 days is accepted.**
   - What changed: `ai/review.md`, `ai/facts.md` and fact F27 accept 180–184 days, `6 * 30` too.
   - Why: four groups wrote it (339403, 344697, 344707, 344711). Before the change, the Dec 17 run suggested
     `Q3_CONDITION` (−5) on two of them and only left a note on the other two. 180 days is the usual way to write half a year, and the data has
     no assignment 5–8 months old, so the rows match.
   - To deduct instead: put "182–183 days" back in those three places and run `npm run grade -- ex2`.
2. **A new Q5 test row** (`data.sql`): vehicle `10000007`, assigned with no date.
   - Why: `associationDate` may be NULL, so an answer that tests `associationDate IS NULL` after the outer join
     returns this vehicle, and the staff's `ID IS NULL` doesn't.
   - Effect: only 344689's Q5 changed (one row extra). The other 230 answers return the same rows as before.
3. **The verbatim check allows for more of what a right-to-left paragraph does** (`grader/ai/verbatim.ts`).
   - What it now accepts:
     - a line's last `+` or `-`, an empty pair `()` (shown as `)(`), or an opening parenthesis before AND or OR, at
       the line's start;
     - a line's first `+` or `-` at its end;
     - a line that is only a comparison, mirrored (`>` for `<`);
     - a line of only `,` `;` `)` in any order.
   - Effect: two answers verify now (344706 1ג, 344710 Q3). No statement of Ex1's extracts changes (noted in
     `docs/signoff/ex1.md`).
   - Still unverified: a mirrored `(` (above). SQL does start lines with `) AND`, so it can't be told apart from a
     moved one.
4. **License A in 1ג (344689).** (Dec 23: the data now has such a driver, §9. The answer itself is still yours to decide.)
   - The answer ranks the licenses with a CASE of B, C and D only, so a driver with license A never counts as lower.
     The staff's query compares the letters (A < B).
   - The data has no driver with license A, so the run can't show the difference. The AI suggests `Q1_CONDITION` on
     this answer (the Dec 17 run before the changes left you a note instead).
   - Decide on the answer. If "A < B" should be tested for everyone, add a driver with license A assigned to a
     vehicle that needs B.

## 8. Before you grade: checklist

1. **Moodle worksheets.** In since Dec 17 (§7). Fetch once more before you publish, in case a late submission came
   in: `npm run fetch -- ex2`, then `npm run grade -- ex2`. AI answers are cached by input, so only new or changed
   submissions cost calls. Set the members of the four held groups (§7) in the members editor.
2. **Solo submissions.** The Dec 14 forum post (350011, מדעי המחשב only) says a solo submission needs Dita's
   approval. A group of one shows the tag "ביחיד" in the grades tab. When the extract found no approval in the
   submission, the tag reads "ביחיד ללא אישור" and the group gets GROUP_SIZE (0 points) and a review reason. Nothing
   is deducted: you decide.
3. **Calibrate on the first 5 submissions** (accept or reject the suggestions, remove the automatic comments you
   disagree with, mark the group as checked), then run `npm run calibrate -- ex2`.
   - Many rejected suggestions → tune `exercises/ex2/ai/review.md` and run `npm run grade -- ex2 --refresh-ai`.
   - A difference you consider correct → add a variant to `reference/queries.sql` (`-- @q3 alt: why`) and run
     `npm run grade -- ex2`.
4. **Sign off this document**, then freeze `comments/v1.ts` with a CHANGELOG entry.
5. **Publish the grades to Moodle** with `npm run publish -- ex2` or the "פרסום למודל" panel, as for Ex1
   (`docs/signoff/ex1.md`, §5 step 6): preview, one group first, then the rest. Never use "Upload grading worksheet":
   it always notifies the students.

## 9. Calibration against a hand grading (December 23, the same 33 submissions)

Claude graded all 231 answers by hand from the PDFs, before opening the results of a fresh run (`--refresh-ai`, every AI
answer asked again), and then compared the two. It is a second opinion by an AI, not a grading by the course staff, and
it was not fully blind: §7 had already named most of the problem answers.

| | Dec 17 run | Fresh run, before the changes | After the changes |
|---|---|---|---|
| Answers where the grader and the hand grading agree | 231 | 231 | 231 |
| Mistakes missed / false suggestions / wrong comment | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Answers that return the staff's rows | 222 | 219 | 221 |
| Copies not found in the PDF text | 8 | 8 | 4 |
| Review reasons, all submissions | 29 | 31 | 19 |

The 9 mistakes, in 5 submissions: 339399 Q4 and Q5 (columns), 339403 Q3 (no `tripNo IS NULL`), 344689 1ג (license A),
Q2 (seats) and Q5 (`associationDate IS NULL`), 344705 Q3 (columns), 344709 Q4 (speed difference) and Q5 (no outer join).
The same 8 suggestions and one automatic comment came in all three runs. Nine mistakes are few, so the test data was
also checked with 61 typical mistakes put into the staff's queries: it told 55 apart from the right answer, and 59 after
the changes. The two left are a trip looked for only in the last half year, and one row per road in Q4.

**What changed:**

1. **The drivers' birthdays were a time bomb.** They were on January 1st, so in the last days of December an age of
   days / 365 came out a year too high, and two right answers (344707 and 344713, Q3) stopped matching. The birthdays are
   now the day of the run (§2).
2. **Four new edge cases in the data** (§2): an event exactly at the trip's start or end, a driver with license A, an
   assignment ten months old, and an assignment whose only trip is under way. No answer that matched stopped matching,
   except 344689's 1ג, which now shows the row it loses.
3. **Queries in right-to-left paragraphs.** In the fresh run the AI copied one parenthesis twice in 344710's Q3, so a
   right answer failed (no deduction, a review reason). `ai/extract.md` now explains how such lines look, and the answer
   ran and matched. The verbatim check also accepts three more forms (`docs/signoff/ex1.md` lists them); 344682's 1א and
   344706's Q2 and Q3 verify now.
4. **Fewer needless review reasons.** An OCR'd answer gets one reason, not two. The AI no longer notes an approval to
   submit alone, or a second way given for Q5.
5. **Accepted explicitly** in the prompts and facts F13 and F22: days / 365 as the age, and the licenses ranked with a CASE
   or a list of pairs, when all four are ranked.

**For you to decide:**

1. **344689's 1ג:** the suggestion `Q1_CONDITION` is right in the hand grading too. Accept it or not.
2. **Age as days / 365** (344707, 344713) costs nothing. It is a year too high for up to two weeks before a birthday. To
   deduct, take it out of `ai/review.md`, `ai/facts.md` and F22.
3. **344680 used another schema.** The brief asks for the solution's schema; this group used their own from Ex1. `Age` is a
   real column in their Ex1 DDL. `FleetName` is not: they state it as an assumption. Neither costs anything now.
4. **Find-and-replace slips** (344702, 344706: §7, "Renames") still cost nothing.

The hand verdicts (`hand.json`) and the three runs are in `results/ex2/calibration/` (git-ignored).
