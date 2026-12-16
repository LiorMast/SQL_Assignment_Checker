# Publishing grades to Moodle

This replaces the "publish" part of §7 in `2026-12-06-sql-assignment-checker-design.md`. It builds on the fetch (`2026-12-15-moodle-fetch-design.md`), whose read-only client it extends with guarded writes.

## Why
Grades are typed into Moodle by hand from the GUI's "רשימה להזנה במודל" page, one student at a time, with "Notify students: No" set on each save. Ex2 is about to be graded, in two courses. The grader should publish the grades itself: `npm run publish -- exN`, or the "פרסום למודל" panel on the Moodle list tab.

## Hard constraints
- **Nothing may notify a student.** No email, no Moodle notification, no mobile push.
- **Every member named on the submission gets the grade, never only the uploader.** A group with a partner who is not resolved is not published at all (from the user, imperative).
- **Never tested on the real site.** Every write is proven on a local mirror of the live Moodle (`tools/moodle-local/`) and against a fake in the selftests. The only requests the build ever sent to the live site are read-only (login plus GETs: the survey). The first real publish is the user's.

## Decisions
From the user:
- **Three modes, chosen at each publish:**
  - `grade`: the grade only. Moodle's feedback comment is left as it is (the field is not sent).
  - `comments`: the grade plus the feedback text, one comment per line.
  - `pdf`: the grade plus the checked PDF as a feedback file, with no comment text. The PDF is the document view's export (`exportAnnotated`, `gui/doc/export.ts`): the marks and red comments, on the tablet's copy when there is one. Every member gets the same file.
- **The mirror is as close to the live Moodle as read-only access allows.**

Mine:
- **Plain HTTP on the fetch's client, not a browser.** The publisher builds every request body itself; that is what guarantees one `sendstudentnotifications=0`.
- **Every write passes one guard.** `MoodleClient.write()` is the only way to send anything but the login form. Its `checkWrite()` allows exactly three requests:
  - the quick-grading save: `POST /mod/assign/view.php` with `action=quickgrade`;
  - the single-student grade form: `POST /mod/assign/view.php` with `action=submitgrade` and its "save changes" button;
  - a feedback file into a draft area: `POST /repository/repository_ajax.php?action=upload`.

  Each allows only its own field names (below). A grading POST must carry exactly one `sendstudentnotifications`, with the value `0`. The grade form must carry `addattempt=0`. Anything else is refused before it is sent.
- **A test can never reach the live site.** When `GRADER_DATA_ROOT` is set (selftests, the test GUI, the mirror's check), the client refuses the live URL.
- **Preview, then publish.** The preview only reads: login, the assignment list, every page of the grading table. It writes a plan (`results/<ex>/moodle-publish/plan.json`) with an id, and for each group its members, what Moodle has now and what would be sent. Publishing takes the plan's id and the groups to publish. It re-reads the grading table first and stops if a selected student changed in Moodle since the preview. Afterwards it reads the table again, checks every value it sent, and writes a log next to the plan.
- **The group is the unit.** A submission's members are the uploader plus everyone named in the PDF: the AI extract matched to the roster (`resolveMembers`), or the grader's `pairs.json` / members editor. Each member gets the group's grade (and comments or PDF), in their own course; a pair split across 2577 and 2561 is published in both. The selection is per group. The verification covers every member, and a group left partly published (one course's save failed) is reported by name.
- **A group is held back whole, even when marked checked,** while any partner is unresolved:
  - a member who is not on the roster (`NOT_IN_ROSTER`) or is on two submissions (`IN_TWO_GROUPS`, `SHARED`);
  - a member review reason other than FUZZY: UNMATCHED, AMBIGUOUS, NO_NAMES, PAIRS_UNKNOWN (`MEMBER_REVIEWS`), or NO_IDS;
  - a member who is not on the grading page, or whose name is on it twice.

  The preview lists it with the reason, to be fixed in the members editor.
- **Only ready groups are published:** every row `status: 'graded'` on the Moodle list (settled, no pending suggestion, members not changed since grading). The others are listed as skipped, with the reason.
- **A student is matched to a grading-page row by full name within the course.** The page shows no participant ID (no blind marking), and its names are the worksheets' names. No match or two matches holds the group.
- **Comments are HTML.** Moodle stores the feedback comment as HTML, so each line is escaped and the lines are joined with `<br>`. A row whose Moodle text already equals ours (as HTML, or as the plain text typed by hand) is not sent.
- **Unchanged rows are not sent.** In `grade` mode a row whose grade is already the same is left out; in `comments` mode one whose grade and comment are; in `pdf` mode one whose grade is the same and that already has our file.
- **The PDF file is named "<assignment> - בדיקה.pdf" and replaces only a file of that name.** It goes into the grade form's draft area with "overwrite"; a feedback file the grader uploaded by hand stays.
- **Quick grading must be on** (a setting of the user's, already on). It makes the page show the raw grade and comment. The preview stops with that instruction when it's off. The publisher never changes a Moodle preference: it sends no `perpage`, `filter`, sort or `quickgrading` parameter.

## What Moodle 4.5 does (MOODLE_405_STABLE source, and the mirror)
- **Quick grading** (`process_save_quick_grades`): a user is touched only when the POST carries their `grademodified_<uid>`. It reads `gradeattempt_<uid>`, `quickgrade_<uid>` and, from the comments plugin, `quickgrade_comments_<uid>` (a missing field leaves the comment as it is). If a grade changed after the page was read (`grademodified` older than the record) the whole save is refused with `errorrecordmodified`. Then `optional_param('sendstudentnotifications', true)` decides the notification: a missing field means yes. One POST per course saves every selected student, across all of the table's pages.
- **The grade form** (`action=grade&userid=<uid>&rownum=0`, saved by `action=submitgrade` with `savegrade`): `apply_grade_to_user` follows the form's `sendstudentnotifications` select, whose default is the assignment's "Notify students" setting (Yes on the live site). A save redirects to `action=savegradingresult`; a refused one shows the form again.
- **Feedback files** reach the form through its draft area (`files_<uid>_filemanager`), which the file picker fills with `repository_ajax.php?action=upload` (the upload repository's id, the draft `itemid`, `ctx_id`, `client_id`, from the form's file manager options). The draft is the teacher's own: nothing reaches the student until the form is saved.
- **No bulk file path is safe.** The feedback-files zip import (`importziplib.php`) and the batch "upload files" action call `notify_grade_modified` unconditionally. Never used.
- **The "graded" notification** goes out only through `assign_user_flags.mailed = 0`, which `notify_grade_modified` sets and the assign cron sends. A new flags row starts at `mailed = 2` ("don't send").

## The live site (surveyed read-only on 2026-12-15, `tools/moodle-local/survey.ts`)
- **Moodle 4.5.16** (the first heading of its `/UPGRADING.md`), theme Boost Union, Hebrew, RTL, Asia/Jerusalem.
- **The six assignments** ("מטלת בית 1–3" in 2577, "מטלה 1–3" in 2561, section "תרגילי בית") have the same settings: file submissions (10 files, 100 MB); feedback comments, feedback files, the offline worksheet, PDF annotation and Solution sheet; "Notify students" defaults to **Yes**; no blind marking, marking workflow or team submission; 100 points.
- **The grading page**: quick grading on, 10 rows a page (up to 5 pages), the "Notify students" box next to the save button **checked**, its hidden `0` disabled. The quick-grading form's own fields are `id`, `action=quickgrade`, `lastpage`, `sesskey` and `_qf__mod_assign_quick_grading_form`. Each row has `selectedusers`, `grademodified_<uid>`, `gradeattempt_<uid>`, `quickgrade_<uid>` and `quickgrade_comments_<uid>`; the name links to `/user/view.php?id=<uid>`. No email column. Plugin columns are numbered (`plugin2`), not named, so the reader finds the fields by name, never by column.
- **Nothing is graded yet**: no grade and no feedback in any assignment, Ex1 included.
- **Third-party plugins on the assignments**: Solution sheet (no grading-form fields, no quick grading, sends nothing) and TomaGrade's plagiarism plugin (off on these assignments; it observes student uploads only and sends them to the vendor). Neither reacts to grading.

## The mirror (`tools/moodle-local/`, see its README)
Docker (`moodlehq/moodle-php-apache:8.3`, Postgres, Mailpit) on 127.0.0.1. The same release, theme and plugins (not TomaGrade: it would send student files to the vendor). The same course ids, cmids, user ids and participant ids, sections, assignment settings, roster, submission files and times, and the grade records' times (which quick grading posts back). Every email goes to Mailpit. `compare.ts` surveys the mirror as the live site was surveyed and lists every difference; a fetch from the mirror gives byte-identical folders.

## Dry run (on the mirror)
Asked for on 2026-12-15: before a real publish, see what it would do to the real student list, without touching the live site.

**Commands.** `npm run publish -- <ex> --confirm <plan id> --dry-run [--groups …] [--rebuild]`, or the panel's "הרצת ניסיון" button (with a "בנייה מחדש של המודל המקומי" box). It takes the same plan and groups as the real publish. The plan stays usable for that publish afterwards.

**Steps.**
1. **The publish's own checks:** the plan is the latest; the chosen groups are ready or unchanged; the live site, read again (GETs only), has not changed since the preview.
2. **The live state goes into the mirror.**
   - **By default, no rebuild (the user's call):** `sync.php` brings the running mirror's assignment for the exercise in each course in line with the live grading tables just read:
     - the students: live user ids and names, enrolled, and any other student unenrolled;
     - each row's submission record (its attempt);
     - each row's grade record: grade, comments and times;
     - a stand-in file for each feedback file, with the same name.
   - **With `--rebuild`:** a fresh survey (`survey.ts`) and `setup.sh`, about 4 minutes. This also refreshes the courses, the settings and the submission files.
3. **A mirror preview, compared with the live one.**
   - The mirror is previewed in a scratch data root (`.cache/moodle-local/dry-run/`, holding copies of the exercise's data).
   - It runs as a child process with `GRADER_DATA_ROOT` set, so its client refuses the live site.
   - Each chosen group must equal the live plan's: the members, their user ids, what Moodle has now, and the status.
   - If a group differs, the copy is not faithful: nothing is published on the mirror, and the differences are reported.
4. **Publish on the mirror and check it.**
   - The chosen groups are published on the mirror, then the assign cron runs.
   - Three counts must each be 0: grades waiting to be mailed, notifications and emails.
   - A second preview reads what each member has afterwards.

**Report.** `results/<ex>/moodle-publish/dry-run-<plan id>.json` holds:
- per group and member: the value before (live) and after (mirror), and ok or the problem from the publisher's own check;
- the three counts;
- links to the mirror's grading pages.

The CLI prints it, and the panel shows it under the plan.

**Seed and sync share one code path (`state.php`).** Both take each row's grade, comments and feedback-file names from the grading table, which shows Moodle's stored values, and no longer from the worksheet.

**Not copied without `--rebuild`:**
- the files of a submission made after the last rebuild (its row gets an empty submission record, which is all the publish reads);
- the course and assignment settings.

**Approaches considered:**
- **Rebuild on every dry run:** exact by construction, but about 5 minutes each time.
- **Sync by default, with a rebuild flag:** chosen by the user. It is fast, and the preview comparison in step 3 shows when the copy drifts.
- **Restore a snapshot of a fresh install, then seed:** faster than a rebuild but still slow, and more moving parts.

## Testing
- `grader/moodle/client.selftest.spec.ts`: `checkWrite()` refuses a missing, repeated or non-zero `sendstudentnotifications`, an unknown field, another path or action, `addattempt=1`; the client refuses the live URL under `GRADER_DATA_ROOT`.
- `grader/moodle/publish.selftest.spec.ts`, against a fake Moodle that models quick grading and the grade form, and records a notification whenever the field is missing or true (a test proves it does):
  - partners: a pair where only one uploaded (both are saved); a pair across the two courses (one save in each); a checked group with an unmatched or ambiguous partner, or a partner missing from the grading page (held whole: nothing is sent for the uploader either);
  - the name join: a missing student, a duplicate name;
  - skipped groups, unchanged rows, a change in Moodle since the preview, an `errorrecordmodified` answer, the verification;
  - each mode, and no notification in any of them.
  - a stale plan id, `--groups`, quick grading off.

  Each of these was checked by breaking the code on purpose (the hold rules, the change check, the verification, every member, the paging, the name reading, the form reader's browser rules): a test fails for each.
- `grader/moodle/html.selftest.spec.ts`: the form reader sends what a browser sends (no disabled field, no button, a select's selected option).
- `gui/jobs.selftest.spec.ts` and `gui/ui.selftest.spec.ts`: the `publish` job's allowlist (a preview by mode, or a plan id with chosen groups, never both); the panel previews, publishes the checked group to every member after a confirm, and a dismissed confirm sends nothing.
- `tools/moodle-local/check.ts`, on the mirror with the real exercise data copied into `.cache/moodle-local/check/`:
  - the fetch from the mirror gives the real submissions byte for byte;
  - `grade`, then `comments`, then `pdf`: after each, Moodle's database has every member of every published group with the values, every other grade row is as it was, no `mailed = 0` row, and a second preview finds nothing left;
  - the assign cron then sends no notification and no email;
  - a control save without the field (sent around the client) produces a notification and an email, so the check would see one.

  Passed on 2026-12-15 with Ex1 (18 groups, 29 students, both courses, in all three modes). The control first found that Moodle silently skips any address under `.invalid` (RFC 2606), so the mirror's made-up addresses are now under `.test`: until then, the email check could not have seen an email.

- The dry run: `grader/moodle/dry-run.selftest.spec.ts` (the plan comparison, the report's groups, the mirror URL guard), the CLI's flag rules in `publish.selftest.spec.ts`. On the mirror with the real Ex1 plan (19 groups, 30 students), 2026-12-15: a dry run, a second one right after it on the dirty mirror, one with the mirror stopped, and one with `--rebuild` all found no difference from the live plan, every member with the values, and 0 waiting, 0 notifications and 0 emails; the plan file was byte-identical afterwards. `sync.php` alone, on a mirror `check.ts` had just written to, with one student deleted: the student back with the same id, all 60 rows equal to the live ones; a live id that the mirror's teacher holds stops it with the rebuild message.

## Files
- `grader/moodle/client.ts`: `write()` and `checkWrite()`; `html.ts`: the page readers; `grading-page.ts`: the grading table, every page.
- `grader/moodle/publish.ts`: `preview` (the plan), `publish` (the saves and the check after them); `grader/publish.ts`: the CLI (`npm run publish`), under the exercise lock.
- `gui/jobs.ts`: the `publish` job; `gui/api/moodle.ts`: `GET /api/exercises/:ex/moodle/plan` (the plan and its log); `gui/client/pages/moodle-publish.ts`: the panel.
- `grader/moodle/fake-moodle.ts`: the selftests' Moodle.
- `grader/moodle/dry-run.ts`: the dry run (`dryRun`, the plan comparison, the report); `tools/moodle-local/mirror.ts`: driving the mirror (start, rebuild, sync, the CLIs against it, its database and mailbox), shared with `check.ts`; `tools/moodle-local/state.php`: the students, enrolments and grading state, shared by `seed.php` and `sync.php`.

## Known limits
- A student whose grade was saved earlier with "Notify students" on, and whose email is still waiting (`mailed = 0`), gets that email when the assign cron next runs, whoever saves next. The teacher's pages can't show it. It only happens if someone graded with notify on before.
- Students are matched to the grading table by name within the course. A name that differs between the worksheet and the page (a renamed student, an old worksheet) holds the group; `npm run fetch` brings the worksheets up to date.
- Members are what the submission's manifest says. A manifest resolved before the worksheets were downloaded has every partner unmatched, and every group is held until a grade run resolves them again.
