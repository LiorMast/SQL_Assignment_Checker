# Ex1 sign-off: reference schema, model, type rules and comments

Grading uses what this page lists. Please check each part, and mark any change you want. Nothing is frozen yet: once
you sign off, `exercises/ex1/comments/v1.ts` is frozen with a CHANGELOG entry.

## 1. Reference schema (`exercises/ex1/reference/schema.sql`)

Source: the course staff's solution ("פתרון מטלה 1.doc") with its tracked changes accepted (`tools/accept-changes.py`).
It runs in the sandbox with no failures and gets no comments from the DDL checks.

Fixes:

1. **tblTrip CHECK is `startDate < EndDate`.** The document has it reversed (`startDate >= EndDate`).
2. **tblTrip `tripNo int identity(1,1)`.** The brief asks for an automatic running number for each trip.
3. **tblElectricVehicle and tblFuelVehicle have `licensePlate` as their primary key.** The document gives them no key.
4. **tblDriver `picture varbinary(max)`.** A plain `varbinary` is `varbinary(1)`, which holds one byte.
5. **tblDatum `outsideTemp smallint` without the `> 0` check.** Outside temperatures can be below zero, and `tinyint` can't hold them.
6. **tblEvent has the missing comma before its FOREIGN KEY clause.** Without it, SQL Server rejects the statement (error 8140). This is the only one of the six that SQL Server rejects.
7. **The Hebrew in the SQL comments is readable again.** The document stored those comments in the wrong encoding. This fix touches only comments.

Kept as written:
- The column-name typos (`fleeNo`, `producationDate`, `KMperBattary`, `longtitude`, `powerPrecentage`, `rendPoint`).
- `IDENTITY` on `fleetNo`.
- The one-letter codes in the CHECKs (district N/H/T/C/J/S/Y, road type C/M/D/L, event type A/D/S/B).

**For you to decide:** fuelType allows four codes (`'G','O8','O6','O5'`), but the brief lists five fuel types. There is no code for diesel (סולר). I left it as written. It changes no student's grade, but the AI review (Task 11) will read this file as the reference.

## 2. The model (`exercises/ex1/reference/model.ts`)

### Entities and the table names that mean them

A student's table matches an entity when its normalised name equals one of the entity's aliases. Normalising:
- lowercase the name
- fold Hebrew final letters and drop quotes (`normalizeName`)
- strip a leading `tbl` or `t_`
- remove `_` and spaces
- strip one trailing `s`

For example, `tblVehicles`, `T_Vehicle` and `vehicle` all become `vehicle`. For the entities that no alias matched, the AI review's table map (entity → table, added in Task 11) names their tables. It also names the tables of failed CREATE TABLE statements. A map entry's table name counts without its schema or quotes (`dbo.tblX`, `[tblX]`). A map entry for an entity the model doesn't have, or for a table the DDL doesn't have, is ignored, with a review reason. If an ignored entry's entity then has no table, that is a review reason, not MISSING_TABLE.

| Entity | Hebrew (shown in details) | Aliases |
|---|---|---|
| Fleet | צי רכב | fleet, vehiclefleet, carfleet, fleetofvehicle, צי, צי רכב |
| Manufacturer | יצרן | manufacturer, manufacture, maker, producer, יצרן |
| OilType | סוג שמן | oiltype, oil, typeofoil, סוג שמן, שמן |
| Vehicle | רכב | vehicle, car, רכב |
| FuelVehicle | רכב דלק | fuelvehicle, fuelcar, gasvehicle, petrolvehicle, רכב דלק. May instead be columns of Vehicle's table if a column matches `/fuel\|oil/i`. |
| ElectricVehicle | רכב חשמלי | electricvehicle, electriccar, ev, רכב חשמלי. May instead be columns of Vehicle's table if a column matches `/battery\|range/i`. |
| Sensor | חיישן | sensor, חיישן |
| Driver | נהג | driver, נהג |
| Assignment | שיוך נהג לרכב | associateto, assignment, drivervehicle, vehicledriver, assigned, assign, שיוך |
| Trip | נסיעה | trip, journey, ride, נסיעה |
| DataSample | נתון | datum, data, sample, datasample, telemetry, telemetrydata, reading, נתון, דגימה |
| Road | כביש | road, כביש |
| Section | מקטע | sectionofroad, section, roadsection, segment, roadsegment, sectioninroad, מקטע |
| TripInSection | נסיעה במקטע | tripinsection, tripsection, tripsegment, tripinsegment, נסיעה במקטע |
| Event | אירוע | event, אירוע |

A table that matches no alias is simply extra (for example, a lookup table such as `tblDistrict`). Extra tables cost nothing, except that every table still needs a primary key.

The vehicle hierarchy (ISA) may be mapped in any of the three ways the lecturer accepts:
- **A table for the vehicle and one for each subtype.** This is the reference's way.
- **One vehicle table.** The subtypes' columns are in the vehicle table: a column matching `/fuel|oil/i` stands for the fuel vehicle, and one matching `/battery|range/i` for the electric vehicle. The subtypes' rules and foreign keys (fuel type, the oil type) are then checked on the vehicle table.
- **Subtype tables only.** When both subtypes have their own tables, the vehicle needs no table of its own. Its foreign keys (to the fleet and the manufacturer) and its license-type rule are not checked. Relationships that point at the vehicle (sensor, assignment, trip, the subtypes) are not counted as missing foreign keys.

### Relationships (each one needs a foreign key from the child table to the parent table)

| Child | Parent | Child | Parent |
|---|---|---|---|
| Vehicle | Fleet | Assignment | Vehicle |
| Vehicle | Manufacturer | Trip | Vehicle |
| FuelVehicle | Vehicle | Trip | Driver |
| FuelVehicle | OilType | DataSample | Trip |
| ElectricVehicle | Vehicle | Section | Road |
| Sensor | Vehicle | TripInSection | Trip |
| Assignment | Driver | TripInSection | Section |
| Event | TripInSection | | |

A relationship counts as having its foreign key in either of these cases:
- The child has a foreign key straight to the parent.
- The child has a foreign key to a table that has a foreign key to the parent, whatever columns either key uses. The reference does it this way: the trip references the assignment's `(licensePlate, ID)`, and the assignment references the vehicle and the driver. A trip that references a surrogate `assignmentNo` counts the same way.

### Constraints

| Rule | Entity | Column (name pattern) | Counts as enforced when… |
|---|---|---|---|
| enum: district | Fleet | `/district\|region\|area\|מחוז/i` | a CHECK on the column names ≥ 2 of: צפון, חיפה, תל אביב, ת"א, מרכז, המרכז, ירושלים, דרום, הדרום, יהודה ושומרון, יו"ש, איו"ש, North, Haifa, Tel Aviv, Center, Central, Centre, Jerusalem, South, Judea and Samaria, Judea & Samaria, N, H, T, C, J, S, Y |
| enum: required license | Vehicle | `/licen/i` | ≥ 2 of A, B, C, D |
| enum: license type | Driver | `/licen.*type\|type.*licen/i` | ≥ 2 of A, B, C, D |
| enum: fuel type | FuelVehicle | `/fuel/i` | ≥ 2 of 95, 96, 98, diesel, gas, octane 95/96/98, LPG, אוקטן 95/96/98, סולר, גז, O5, O6, O8, G |
| enum: road type | Road | `/type/i` | ≥ 2 of כביש ארצי ראשי, כביש ארצי, כביש אזורי, כביש מקומי (also without "כביש"), main national, national, regional, local, C, M, D, L |
| enum: event type | Event | `/type/i` | ≥ 2 of סטייה/סטיה מנתיב, תאונה, האצה רגעית, האצה, בלימת פתע, בלימה, lane departure, lane deviation, accident, sudden acceleration, acceleration, sudden braking, hard braking, braking, A, D, S, B |
| range: severity 1–5 | Event | `/sever/i` | the column's CHECKs hold both bounds; `> 0` and `< 6` also count |
| compare: start before end | Trip | `/start/i` and `/end/i` | one CHECK mentions both columns |
| identity | Trip | (any column) | the trip table has an IDENTITY column |

How the values are compared:
- Case, spaces and punctuation are ignored, so `Tel-Aviv` equals `tel aviv`.
- English and Hebrew values both count.
- The one-letter codes are the reference's own codes.
- An enum or a range also counts as enforced by a foreign key on the column (a lookup table instead of a CHECK).
- If no column of the table matches an enum's or a range's pattern (the student named it differently), one CHECK anywhere in the table that holds ≥ 2 of the values, or both bounds, counts as enforced. Otherwise you get a review reason naming the rule, not MISSING_CHECK. The same goes for a compare rule when either of its columns has no match (`arrivalTime > departureTime`).
- If the column has a CHECK that doesn't hold the values or the bounds (other codes, `LIKE '[A-D]'`, one bound only), no points are taken. You get a review reason instead, to judge it by hand.
- MISSING_CHECK is deducted only when the check can read the rule: a matching column with no CHECK (or foreign key) on it, or two matching compare columns with no CHECK that mentions both.

### Failed statements, missing input and OCR (how the DDL checks treat them)

- **Failed statement.** A statement that failed costs points (DDL_ERRORS) only when the AI review (Task 11) classifies it as the student's own error. The AI's one-sentence note on what is wrong goes into the comment's detail, so the student sees it. A failure that is unclassified, a PDF artifact or another dialect costs nothing. It becomes a review reason. A statement that failed only because another one failed (its foreign key points at a table that was not created) is left unclassified, so one mistake is deducted once and the grader looks at the rest.
- **Only DDL counts.** DDL_ERRORS counts failed DDL statements only (CREATE, ALTER, DROP and the like), never DML: a statement that starts with INSERT, UPDATE, DELETE, SELECT, EXEC, MERGE or WITH. Students add INSERTs meant to fail, to show their constraints working. A failed DML statement stays listed in `ddl-run.json` for the GUI, with no deduction and no review reason, and it never stands for a missing table.
- **The DDL as the AI copied it.** The AI is asked to copy SQL only: the statements and the SQL comments in the code, never the document's headings, explanations or captions between them (on the first real run, headings copied between statements caused most of the failed statements). The AI's copy of the DDL is checked statement by statement, in order, against the PDF's text. Each statement is looked for after the one before it, so a statement the AI moved is not verified. Number-only lines of the PDF's text (page numbers) are ignored, but those of the copy still count. Comments and the spacing next to punctuation are ignored. Hebrew is compared letter for letter but in any order, because pdftotext reverses it, and a quote, an N prefix, [ ] or a parenthesis may sit on either side of it (bidi moves them with the Hebrew: `N'גז'))` comes out as `N'))'זג`), as long as it is on the same line. A line's last `,`, `;` or `)` may sit at the line's start, right before a letter: pdftotext puts it there when the code is in a right-to-left paragraph (`,SELECT a, b` for `SELECT a, b,`). A zero-width space counts as a space. (These three came with Ex2, on December 15: in the Ex1 extracts they verify 30 more statements, in 4 submissions, and unverify none. Ex1's results change only if Ex1 is graded again.) More of the same kind came with Ex2's final submissions, on December 17: a line's last `+` or `-`, an empty pair `()` (as `)(`) and an opening parenthesis before AND or OR may sit at its start too, and a line's first `+` or `-` at its end; a line that is only a comparison may be mirrored (`<` as `>`), and a line that is only `,` `;` `)` may be in any order. They change no statement of the Ex1 extracts. Three more came on December 23, with Ex2's calibration: `) AND EXISTS` for `AND EXISTS (` when the next line doesn't open the parenthesis, a line `;(` for `);`, and a `;` before a line's comparison for one at its end (`OR a ; > b` for `OR a > b;`). They change no statement of the Ex1 extracts either. Keywords, names, numbers, and commas and parentheses away from Hebrew must match exactly; a parenthesis next to Hebrew still counts, and so does the way it faces. The AI's copy runs when it holds every CREATE/ALTER TABLE of its pages; otherwise the pages' text runs, with a review reason. Statements not found in the PDF text still run as the AI copied them. They are listed in `ddl-run.json` (`unverified`), a review reason names them, and their failures are never deducted, because the copy may be the AI's mistake. They become a review reason instead, and they may hide a missing table. A table that an unverified statement created or changed is treated like a table touched by a failed statement (below): no NO_PK, MISSING_FK, MISSING_CHECK, NO_IDENTITY or INEFFICIENT_TYPES on it, and a review reason names it. When the pages were OCR'd, the OCR's own review reason covers this, and the statements aren't named again. Accepted risks: if the PDF has an unterminated `/*` and the AI's copy closes it, the commented-out statements run and verify; spacing inside a literal next to a quote or punctuation (`'a '` = `'a'`) is not compared; a parenthesis the AI moved to the other side of a Hebrew run it touches is not caught; nor is a line's last `,`, `;` or `)` that the AI moved to the start of the same line, a `+` or `-` it moved to the other edge of its line, or the direction of a comparison alone on its line.
- **Table order.** DDL_TABLE_ORDER counts a statement that ran before a table it needs only when that statement and every statement after it are the student's own text: found in the PDF's text, in order, and not OCR. Otherwise the order may be the AI's, and you get a review reason instead.
- **Table touched by a failed statement.** Its keys, constraints and types are not checked. This applies to every table a failed CREATE or ALTER TABLE names (a statement taken out of a PDF may hold several), so one error is never deducted twice. A review reason names those tables. Under the label "ממצאים אוטומטיים לבדיקה (לא נוכו)", the same review reason lists what NO_PK, MISSING_FK, MISSING_CHECK, NO_IDENTITY and INEFFICIENT_TYPES find on those tables (the ones that exist), one line per comment with its number. They are hints for you to confirm against the PDF: never flags, never points. The same goes for the tables of unverified statements.
- **Out-of-date AI review.** review.json keeps the sha256 of the ddl-run.json the review read. If ddl-run.json has changed since (or the review.json is older than this check), the review's classification of failed statements and its table map are not used, and you get a review reason saying the AI review is out of date. Its notes and pending suggestions are still shown: they are about the document, and they cost nothing until you accept them. A reference file (the brief, the staff schema) missing during the review is a review reason too.
- **Missing tables after a failed statement.** Sometimes a CREATE TABLE fails under a name that neither the aliases nor the AI map knows, or a statement that is not the student's own error fails (a PDF artifact, another dialect, unclassified, OCR), and some entities then have no table. You get a review reason instead of MISSING_TABLE: the garbled text may hide those tables. MISSING_TABLE is deducted when every failure is the student's own error.
- **Unrecognised table names.** Some entities have no table, some tables match no alias, and no AI map was supplied. You get a review reason that names both, instead of MISSING_TABLE. When the AI map was supplied, the entities it leaves without a table get MISSING_TABLE.
- **Statement over 10 seconds.** It is stopped. You get a review reason, and no points are taken.
- **Another dialect.** A statement that ran only after it was translated from another dialect gets OTHER_DIALECT (0 points). That covers MySQL, PostgreSQL, Oracle and SQLite. A failed statement never gets OTHER_DIALECT.
- **OCR source.** A DDL read from an image by OCR gets OCR_SOURCE (0 points) plus a review reason. Its failed statements are never deducted, and OCR text with no statements at all is not MISSING_DDL. When the AI extract copied it, its other checks run on the statements found in the OCR text. Without the AI extract, every statement counts as unverified, so its tables get the hints above and no deduction.
- **DDL never ran.** If `ddl-run.json` is missing, or SQL Server itself failed, you get a review reason and no points are taken.
- **No DDL without the AI.** If no DDL was found and the extract ran without the AI, you get a review reason, not MISSING_DDL. The DDL may be an image.
- **MISSING_DDL.** It always comes with the review reason "לא נמצא DDL בהגשה – יש לוודא שאין DDL במסמך (למשל בצילום מסך)": the AI alone may have missed DDL shown as a screenshot, so the row stays highlighted until you confirm it.
- **DDL only in an attached .sql file.** When the document has no DDL, the attached .sql with the most CREATE TABLE statements is run, with a review reason naming it. When the document has DDL, an attached .sql is run only if its CREATE TABLE count matches the document's. When no DDL ran but the submission holds a .sql file that was not run, you get a review reason, not MISSING_DDL.
- **FEW_CONSTRAINTS.** It counts 3 points for each constraint below 4, but only when the AI extract counted them. Otherwise you get a review reason.

## 3. Inefficient types (`exercises/ex1/type-rules.ts`)

Each column that a rule hits is one INEFFICIENT_TYPES item (1 point each, at most 6).

| Type | Column name | Except columns named |
|---|---|---|
| `nvarchar(max)`, `varchar(max)`, `ntext`, `text` | any | `/desc\|note\|comment\|remark\|picture\|photo\|image\|url/i` |
| `bigint` | `/year\|seat\|severity\|count\|level\|num/i` | key columns: primary key, identity and foreign key columns (a foreign key must have the type of the key it references) |

## 4. Comments table (`exercises/ex1/comments/v1.ts`, draft)

Sections cap their deductions: ERD 30, tables in 3NF 20, constraints 15, DDL 35. `auto` comments come from the checks above. The AI suggests `ai` comments, and they count only after you accept them. Procedure comments (101 and up) are shared by all exercises (`grader/procedure-comments.ts`).

| No. | Key | Points | Section | By | Text |
|---|---|---|---|---|---|
| 1 | `ERD_MISSING_ENTITY` | 4 per item, max 16 | תרשים ERD (erd) | ai | ישות חסרה בתרשים ה-ERD |
| 2 | `ERD_MISSING_RELATIONSHIP` | 3 per item, max 12 | תרשים ERD (erd) | ai | קשר חסר בתרשים |
| 3 | `ERD_WRONG_CARDINALITY` | 2 per item, max 10 | תרשים ERD (erd) | ai | עוצמת קשר (קרדינליות) שגויה |
| 4 | `ERD_ISA` | 4 | תרשים ERD (erd) | ai | ההורשה (ISA) של רכב חשמלי/רכב דלק לא מומשה כנדרש |
| 5 | `ERD_WEAK_ENTITY` | 3 | תרשים ERD (erd) | ai | מקטע כביש לא מומש כישות חלשה כנדרש |
| 6 | `ERD_RELATIONSHIP_ATTRIBUTE` | 3 | תרשים ERD (erd) | ai | תאריך השיבוץ האחרון חסר או אינו מוגדר כתכונת קשר |
| 7 | `ERD_MISSING_ATTRIBUTES` | 1 per item, max 6 | תרשים ERD (erd) | ai | תכונות חסרות בתרשים |
| 8 | `ERD_KEYS_NOT_MARKED` | 3 | תרשים ERD (erd) | ai | מפתחות לא סומנו בתרשים |
| 9 | `ERD_UNREADABLE` | 0 | תרשים ERD (erd) | ai | התרשים אינו קריא או לא שורטט בתוכנה – נבדק ידנית |
| 10 | `NF_NOT_3NF` | 4 per item, max 12 | טבלאות בנרמול 3 (nf) | ai | טבלה שאינה בנרמול 3 |
| 11 | `NF_KEYS_NOT_MARKED` | 5 | טבלאות בנרמול 3 (nf) | ai | מפתחות ראשיים/זרים לא סומנו או לא צוינה הטבלה שאליה מפנה המפתח הזר |
| 12 | `NF_MISMATCH_ERD` | 3 | טבלאות בנרמול 3 (nf) | ai | אי-התאמה בין התרשים לטבלאות |
| 13 | `FEW_CONSTRAINTS` | 3 per item, max 12 | אילוצים (constraints) | auto | פחות מ-4 אילוצים שלא ניתן לממש ברמת הטבלה |
| 14 | `CONSTRAINT_ENFORCEABLE` | 2 per item, max 8 | אילוצים (constraints) | ai | אילוץ שניתן לממש ברמת הטבלה הוצג כאילוץ שלא ניתן לממש בה |
| 15 | `DDL_ERRORS` | 2 per item, max 10 | DDL (ddl) | auto | שגיאות בהרצת ה-DDL ב-SQL Server |
| 16 | `DDL_TABLE_ORDER` | 2 | DDL (ddl) | auto | סדר יצירת הטבלאות שגוי (הפניה לטבלה שטרם נוצרה) |
| 17 | `MISSING_TABLE` | 3 per item, max 12 | DDL (ddl) | auto | טבלה חסרה ב-DDL |
| 18 | `NO_PK` | 2 per item, max 8 | DDL (ddl) | auto | טבלה ללא מפתח ראשי |
| 19 | `MISSING_FK` | 2 per item, max 10 | DDL (ddl) | auto | מפתח זר חסר |
| 20 | `MISSING_CHECK` | 1 per item, max 10 | DDL (ddl) | auto | אילוץ ברמת הטבלה חסר (רשימת ערכים, טווח או השוואה) |
| 21 | `NO_IDENTITY` | 2 | DDL (ddl) | auto | מספר רץ אוטומטי (IDENTITY) לא הוגדר לנסיעה |
| 22 | `INEFFICIENT_TYPES` | 1 per item, max 6 | DDL (ddl) | auto | טיפוסי נתונים לא יעילים |
| 23 | `DDL_MISMATCH_TABLES` | 2 | DDL (ddl) | ai | אי-התאמה בין ה-DDL לטבלאות בנרמול 3 |
| 24 | `MISSING_DDL` | 35 | DDL (ddl) | auto | לא הוגש DDL |
| 25 | `OTHER_DIALECT` | 0 | DDL (ddl) | auto | נכתב בתחביר של מערכת אחרת – התקבל ללא הורדת נקודות |
| 26 | `OCR_SOURCE` | 0 | DDL (ddl) | auto | ה-DDL הוגש כתמונה – נבדק ידנית |
| 27 | `ERD_REDUNDANT_ENTITY` | 2 per item, max 6 | תרשים ERD (erd) | ai | ישות מיותרת בתרשים (שאינה נדרשת בסיפור) |
| 28 | `ERD_WRONG_RELATIONSHIP` | 3 per item, max 9 | תרשים ERD (erd) | ai | קשר שגוי בתרשים (בין ישויות שאינן קשורות כך בסיפור) |
| 29 | `NF_MISSING_TABLE` | 3 per item, max 12 | טבלאות בנרמול 3 (nf) | ai | טבלה חסרה בטבלאות בנרמול 3 |
| 30 | `DDL_MISSING_CONSTRAINT` | 1 per item, max 6 | DDL (ddl) | ai | אילוץ הנובע מהסיפור חסר ב-DDL |

Comments 27–30 came with the fact-sheet review (§6); their points are a proposal to confirm. `DDL_MISSING_CONSTRAINT` is only for a constraint the story implies that the automatic rules above (§2) don't check, for example a UNIQUE license number or a positive number of seats.


## 5. Before you grade: checklist

1. **Open the GUI:** run `npm run gui`, then open http://localhost:5180.
   - The GUI listens on this computer only.
   - `--lan` opens it to the network. That exposes the students' PDFs and lets anyone on the network edit grades.
2. **Calibrate on the first 5 submissions.** In the grades tab:
   - accept or reject each AI suggestion
   - remove any automatic comment you disagree with
   - add any comment that is missing
   - mark the group as checked

   Then run `npm run calibrate -- ex1`. The comments at the top of its table have the most rejections:
   - many rejected suggestions → tune `exercises/ex1/ai/review.md`
   - many removed automatic comments → tune `exercises/ex1/reference/model.ts`

   Re-grade afterwards:
   - after a model change, run `npm run grade -- ex1`. The AI answers are cached.
   - after a prompt change, run `npm run grade -- ex1 --refresh-ai`. That makes 33 Opus calls on your subscription. Re-check the suggestions you already accepted: a decision is stored by comment number, so it carries over to the new suggestion.
3. **Decide the open questions:**
   - the diesel fuel code (§1)
   - three policy cases from the real run. Each is visible in the GUI with its review reason.
     - A vehicle table that keeps the oil type as a column, with no oil-type table: MISSING_TABLE, −3.
     - MISSING_TABLE (−3) on a submission whose statements are all unverified, because every identifier is in Hebrew.
     - A stray Hebrew letter between two CREATE TABLEs, which the AI classified as a student error: DDL_ERRORS, −2.
4. **Check the unverified tables by hand.** In 17 submissions, some tables could not be verified against the PDF. Most of these submissions use Hebrew identifiers.
   - Those tables get no automatic deductions.
   - Their review reason names them and lists `ממצאים אוטומטיים לבדיקה (לא נוכו)`: what the checks would have flagged.
   - Confirm each against the PDF and add the comments by hand.
5. **Sign off this document**, then freeze `comments/v1.ts` with a CHANGELOG entry.
6. **Publish the grades to Moodle**, with `npm run publish -- ex1` or the Moodle tab's "פרסום למודל" panel. Every member of a group gets its grade, in their own course, with no notification. Never use "Upload grading worksheet", the feedback-files zip import or "upload files": they always notify the students.
   - Once, as a safety net: in each assignment's settings (Notifications), set the default for "Notify students" to No. A save made by hand then defaults to no notification too.
   - Quick grading must be on (Moodle → the assignment → View all submissions, under the table).
   - Preview first: `npm run publish -- ex1 --mode grade|comments|pdf`. It only reads Moodle. Fix the held groups (a partner who can't be placed) in the grades tab's members editor; the skipped ones are not checked yet.
   - Publish **one** group first (`npm run publish -- ex1 --confirm <plan id> --groups <submission id>`). In Moodle, check its members' grade and feedback, and that no notification went out.
   - Then preview again and publish the rest. The command reads every saved row back and names any group left incomplete.
   - Entering by hand from the "רשימה להזנה במודל" list still works: set "Notify students: No" at the bottom of the page on every save.
7. **A late or emailed submission:** put it in `manual-submissions/ex1/`, then run a full `npm run grade -- ex1`. `--student` refuses a new or replaced manual submission.
8. **The one Word submission** is converted again on every full grade. Each full grade therefore makes 2 new AI calls, and its suggestions may change. Re-check its accepted suggestions after each full grade.

## 6. The fact sheet (`exercises/ex1/reference/facts.json`)

The AI review checks each submission against this sheet, fact by fact: what the submission did and did not do in the ERD, the tables in 3NF and the DDL. `npm run facts -- ex1` built it once, with the AI, from the brief, the staff's solution (`פתרון מטלה 1.doc`) and `reference/schema.sql`.

- **Read it before grading.** Every fact has a part (`erd`, `nf`, `ddl`), a Hebrew text, the accepted alternatives and the comment that applies when the fact is missing or wrong.
- **Edit it by hand** to fix or add a fact. `npm run facts -- ex1` never overwrites it; `--force` builds it again from scratch and loses your edits.
- After a change, run `npm run grade -- ex1`. The review's cache key covers the sheet, so every submission is reviewed again (one Opus call each).
- In the document view, the comments pane shows each submission's checklist ("רשימת עובדות"). A missing or wrong fact opens its pin on the page.
- DDL facts that the automatic checks cover (§2) get a status in the checklist but never an AI suggestion. A constraint the automatic checks don't cover gets `DDL_MISSING_CONSTRAINT` (§4).
