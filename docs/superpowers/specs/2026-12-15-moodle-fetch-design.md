# Fetching submissions from Moodle

This replaces the "fetch" part of §7 in `2026-12-06-sql-assignment-checker-design.md`. Publishing grades (§7's `publish`) is not covered here and stays as that section describes it.

## Why
Until now, submissions were downloaded by hand from both courses with "Download all submissions", then unzipped into `exercises/<ex>/הגשות/<dept>/`. The grading worksheets were also downloaded by hand into `exercises/<ex>/moodle/<dept>.csv`, and Ex2 had none. This step does both for an exercise, on demand: `npm run fetch -- exN`, or the "הורדה ממודל" card on the GUI's steps tab.

## Decisions
- **On demand only.** It never runs on a schedule or inside `grade`.
- **Replace and report.** Moodle's copy replaces the local one. The output lists new, changed and removed submissions by participant ID. A changed submission that already has annotations (`annotations/<id>.json`) is marked, because its marks may no longer line up with the pages.
- **Assignment by name.** exN is the assignment in the "תרגילי בית" section named "מטלת בית N" (course 2577) or "מטלה N" (course 2561). Anything other than exactly one match stops the fetch, which then lists what it found.
- **Plain HTTP, not a browser.** Login and downloads need no JavaScript. Node's `fetch` with a small cookie jar is enough, and it's easy to fake in tests. Each run logs in fresh: no session file. §7's `.moodle-session.json` is not used.
- **Read-only by construction.** `grader/moodle/client.ts` exposes `login()` and `get()` only. The single POST it can make is the login form. Redirects are followed only on the Moodle origin. Fetching can't notify students.
- **One login attempt per run.** A failed login is never retried, so a typo can't lock the account.
- **All or nothing.** Both courses are downloaded into staging folders (`הגשות/.fetch-<dept>/`, which `collect()` skips) and checked before anything local changes. Any failure stops the fetch, and the local copies stay as they were.
- **"No submissions" comes only from the assignment list's count.** When the count is 0, the course's download is skipped and its folder ends up empty. When the count is above 0, a non-zip answer to "download all" is an error: a lost session must not wipe the local folders.
- **A worksheet that can't be downloaded is a warning, not a failure.** That happens when the assignment's "offline grading worksheet" feedback type is off. The old CSV stays.
- **The CLI accepts any `exN` that has an `exercises/exN/` folder,** so an exercise can be fetched before its grader exists. The GUI card is on the registered exercises' steps tabs.

## What Moodle looks like (checked on 2026-12-15, read-only)
- **Login.** `/login/index.php` is a plain form with `logintoken`, `username` and `password`; cookies `MoodleSession` and `SEVERID`.
  - Success: a 303 to `/login/index.php?testsession=<userid>`, then `/my/`.
  - Failure: a 303 to `/login/index.php?loginredirect=1`.
  - Not logged in: any page answers 303 to `/login/index.php`.
- **Assignment list.** `/mod/assign/index.php?id=<course>` holds a `generaltable`. Its columns are section, assignment, due date, submissions and grades. The section cell is filled only on the first row of each section. The assignment cell links to `/mod/assign/view.php?id=<cmid>`. The submissions column is a plain count.
- **Download all.** `/mod/assign/view.php?id=<cmid>&action=downloadall` answers `application/x-zip`. Its entries are `<Full name>_<participantId>_assignsubmission_file/<file>`, UTF-8 names (flag set), with no directory entries. The layout depends on the teacher's "Download submissions in folders" preference; a flat zip stops the fetch with a message to turn it on. With no submissions, it answers an HTML page ("לא הוגש שום דבר עבור מטלה זו") instead of a zip.
- **Worksheet.** `/mod/assign/view.php?id=<cmid>&plugin=offline&pluginsubtype=assignfeedback&action=viewpluginpage&pluginaction=downloadgrades` answers `text/csv`: UTF-8 with a BOM, and the Hebrew headers `parseWorksheet` already reads.
- **Ex2 is "מטלת בית 2" (cmid 192124) in course 2577 and "מטלה 2" (cmid 192121) in course 2561, due 16.12.2026 23:59.**

## Credentials
`MOODLE_USERNAME` and `MOODLE_PASSWORD` are read from the environment, else from `.env` through `parseEnv` (`grader/env.ts`, shared with the SQL Server password). The keys never enter `process.env`. In `.env`, an unquoted value that starts with `#` is read as a comment, so such a password must be quoted. The CLI's error message says so.

## Testing
`grader/moodle/fetch.selftest.spec.ts` runs the CLI against a fake Moodle (`node:http`, through `GRADER_MOODLE_URL`). The cases:
- a first fetch
- a re-fetch with new, changed (annotated) and removed submissions
- a wrong password
- a missing or ambiguous assignment
- an HTML answer instead of the zip
- a redirect to another site
- a flat zip
- a missing worksheet

The first fetch and the failed login also check that the login was the only POST.
