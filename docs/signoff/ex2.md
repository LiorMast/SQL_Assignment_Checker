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
- Assignments are 1–4 months old, or a year and more; never 5–8 months. "The last half year" by `DATEDIFF(month)`
  or by `DATEADD` then agree.
- Birthdays are on January 1st, so age by `DATEDIFF(year)` and the exact age agree.
- No speed limit is 0, so a ratio of speeds never divides by zero.
- No section number is 0. `sectionNo` is tinyint, and `S2.sectionNo - 1` would overflow below 0. One student's way
  of writing it, `S2.sectionNo - S1.sectionNo = 1`, overflows on the reference data too: the self-test uses
  `S1.sectionNo = S2.sectionNo - 1`.

| Question | Rows the reference returns | Edge cases in the data |
|---|---|---|
| 1א | 3 | an event before the trip started; an event after it ended (checking only the start loses it); an open trip (`EndDate` NULL) with an event before it started (in) and one after (out) |
| 1ב | 2 | installed the year before the vehicle was made (in); installed in the same year (out; in with `<=`); installed later (out) |
| 1ג | 2 | equal license types (out); a driver with a higher license than needed (out; in with `<>`); two drivers below a vehicle that needs D (in) |
| 2 | 2 | a vehicle assigned twice (returned once only with DISTINCT); made in 2019 (out); exactly 5 seats (out); never assigned (out) |
| 3 | 3 | an assignment with no trip while its vehicle has a trip by another driver (joining the trip on the plate alone loses it); one with no trip while its driver has a trip on another vehicle (joining on the driver alone loses it); an assignment two years old and one a year old (out) |
| 4 | 2 | exactly 1.5 times (in; an integer ratio `60 / 40 = 1` loses it); sections not consecutive (out, also 2 times apart); consecutive numbers on different roads (out) |
| 5 | 2 | a fleet with no vehicles (a LEFT JOIN from the fleet returns it); vehicles with and without assignments |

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
question's 20 points. Procedure comments (101 and up) are shared by all exercises.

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
| 1 | `Q1_MISSING` | 7 per part, max 20 | שאלה 1 (q1) | auto | שאלה 1 – לא הוגשה תשובה |
| 2 | `Q1_ERROR` | 5 per part, max 15 | שאלה 1 (q1) | auto | שאלה 1 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 3 | `Q1_FORBIDDEN` | 5 per part, max 15 | שאלה 1 (q1) | auto | שאלה 1 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 4 | `Q1_COLUMNS` | 3 per part, max 9 | שאלה 1 (q1) | ai | שאלה 1 – עמודות חסרות או שגויות בפלט |
| 5 | `Q1_DUPLICATES` | 3 per part, max 9 | שאלה 1 (q1) | ai | שאלה 1 – שורות כפולות בתוצאה |
| 6 | `Q1_CONDITION` | 5 per part, max 15 | שאלה 1 (q1) | ai | שאלה 1 – תנאי סינון שגוי או חסר |
| 7 | `Q1_JOIN` | 5 per part, max 15 | שאלה 1 (q1) | ai | שאלה 1 – צירוף שגוי או חסר בין הטבלאות |
| 8 | `Q1_LOGIC` | 10 per part, max 20 | שאלה 1 (q1) | ai | שאלה 1 – השאילתה אינה מחזירה את הנדרש |
| 9 | `Q2_MISSING` | 20 | שאלה 2 (q2) | auto | שאלה 2 – לא הוגשה תשובה |
| 10 | `Q2_ERROR` | 5 | שאלה 2 (q2) | auto | שאלה 2 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 11 | `Q2_FORBIDDEN` | 5 | שאלה 2 (q2) | auto | שאלה 2 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 12 | `Q2_COLUMNS` | 3 | שאלה 2 (q2) | ai | שאלה 2 – עמודות חסרות או שגויות בפלט |
| 13 | `Q2_DUPLICATES` | 3 | שאלה 2 (q2) | ai | שאלה 2 – שורות כפולות בתוצאה |
| 14 | `Q2_CONDITION` | 5 | שאלה 2 (q2) | ai | שאלה 2 – תנאי סינון שגוי או חסר |
| 15 | `Q2_JOIN` | 5 | שאלה 2 (q2) | ai | שאלה 2 – צירוף שגוי או חסר בין הטבלאות |
| 16 | `Q2_LOGIC` | 10 | שאלה 2 (q2) | ai | שאלה 2 – השאילתה אינה מחזירה את הנדרש |
| 17 | `Q3_MISSING` | 20 | שאלה 3 (q3) | auto | שאלה 3 – לא הוגשה תשובה |
| 18 | `Q3_ERROR` | 5 | שאלה 3 (q3) | auto | שאלה 3 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 19 | `Q3_FORBIDDEN` | 5 | שאלה 3 (q3) | auto | שאלה 3 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 20 | `Q3_COLUMNS` | 3 | שאלה 3 (q3) | ai | שאלה 3 – עמודות חסרות או שגויות בפלט |
| 21 | `Q3_DUPLICATES` | 3 | שאלה 3 (q3) | ai | שאלה 3 – שורות כפולות בתוצאה |
| 22 | `Q3_CONDITION` | 5 | שאלה 3 (q3) | ai | שאלה 3 – תנאי סינון שגוי או חסר |
| 23 | `Q3_JOIN` | 5 | שאלה 3 (q3) | ai | שאלה 3 – צירוף שגוי או חסר בין הטבלאות |
| 24 | `Q3_LOGIC` | 10 | שאלה 3 (q3) | ai | שאלה 3 – השאילתה אינה מחזירה את הנדרש |
| 25 | `Q4_MISSING` | 20 | שאלה 4 (q4) | auto | שאלה 4 – לא הוגשה תשובה |
| 26 | `Q4_ERROR` | 5 | שאלה 4 (q4) | auto | שאלה 4 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 27 | `Q4_FORBIDDEN` | 5 | שאלה 4 (q4) | auto | שאלה 4 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 28 | `Q4_COLUMNS` | 3 | שאלה 4 (q4) | ai | שאלה 4 – עמודות חסרות או שגויות בפלט |
| 29 | `Q4_DUPLICATES` | 3 | שאלה 4 (q4) | ai | שאלה 4 – שורות כפולות בתוצאה |
| 30 | `Q4_CONDITION` | 5 | שאלה 4 (q4) | ai | שאלה 4 – תנאי סינון שגוי או חסר |
| 31 | `Q4_JOIN` | 5 | שאלה 4 (q4) | ai | שאלה 4 – צירוף שגוי או חסר בין הטבלאות |
| 32 | `Q4_LOGIC` | 10 | שאלה 4 (q4) | ai | שאלה 4 – השאילתה אינה מחזירה את הנדרש |
| 33 | `Q5_MISSING` | 20 | שאלה 5 (q5) | auto | שאלה 5 – לא הוגשה תשובה |
| 34 | `Q5_ERROR` | 5 | שאלה 5 (q5) | auto | שאלה 5 – השאילתה אינה רצה ב-SQL Server (שגיאה בשאילתה) |
| 35 | `Q5_FORBIDDEN` | 5 | שאלה 5 (q5) | auto | שאלה 5 – שימוש בתצפית (view) או בטבלה זמנית, בניגוד להנחיות |
| 36 | `Q5_COLUMNS` | 3 | שאלה 5 (q5) | ai | שאלה 5 – עמודות חסרות או שגויות בפלט |
| 37 | `Q5_DUPLICATES` | 3 | שאלה 5 (q5) | ai | שאלה 5 – שורות כפולות בתוצאה |
| 38 | `Q5_CONDITION` | 5 | שאלה 5 (q5) | ai | שאלה 5 – תנאי סינון שגוי או חסר |
| 39 | `Q5_JOIN` | 5 | שאלה 5 (q5) | ai | שאלה 5 – צירוף שגוי או חסר בין הטבלאות |
| 40 | `Q5_LOGIC` | 10 | שאלה 5 (q5) | ai | שאלה 5 – השאילתה אינה מחזירה את הנדרש |
| 41 | `Q5_NO_OUTER_JOIN` | 10 | שאלה 5 (q5) | auto | שאלה 5 – לא נעשה שימוש בצירוף חיצוני (OUTER JOIN) כנדרש |
| 42 | `OTHER_DIALECT` | 0 | – | auto | נכתב בתחביר של מערכת אחרת – התקבל ללא הורדת נקודות |
| 43 | `OCR_SOURCE` | 0 | – | auto | השאילתות הוגשו כתמונה – נבדקו ידנית |

**For you to decide:** every number in the points column. They are a proposal. In particular:
- `Q1_MISSING` is 7 per part (20 ÷ 3, rounded up), so three missing parts cost the question's 20.
- `Q5_NO_OUTER_JOIN` is 10: half the question, for the right rows in a way the question rules out.
- `LOGIC` (10) is for an answer that misses the question as a whole; the narrower kinds are for one wrong part of a
  query that is otherwise right.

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
- **A judgment call.** One group checks the half year as `DATEDIFF(DAY, …) <= 180`. Its rows match (the test data has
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
  for two students. Both go away once the worksheets are in.

## 7. Before you grade: checklist

1. **Moodle worksheets.** Ex2's are not in yet (the assignment is due Dec 16, 23:59). Until they are:
   - members are matched by the names in the PDFs only, and each group gets a review reason;
   - lateness is not checked.

   After the deadline, run `npm run fetch -- ex2` (both courses' submissions and worksheets), then
   `npm run grade -- ex2` again. AI answers are cached by input, so only new or changed submissions cost calls.
   Until that grade run, every partner named in a PDF stays unmatched, and the publisher holds every group.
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
