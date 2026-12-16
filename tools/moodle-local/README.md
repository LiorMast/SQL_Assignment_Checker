# The local Moodle mirror

A copy of the live Ruppin Moodle (moodle.ruppin.ac.il), made as close to it as read-only access allows, to prove that
the publisher (`npm run publish`, `grader/moodle/publish.ts`) saves the right values and notifies no one. Nothing is
ever tested on the live site. Everything here runs on 127.0.0.1. The mirror holds the real roster and submission
files, so its data lives only in `.cache/moodle-local/` and the Docker volumes. Both are git-ignored, and nothing
leaves the machine, except pages viewed from another device while the GUI runs with `--lan`: then the GUI serves the
mirror on its port+2 (`gui/mirror-proxy.ts`, behind the mirror's own login), and the mirror still listens on 127.0.0.1.

Design: `docs/superpowers/specs/2026-12-15-moodle-publish-design.md`.

## What is mirrored
From the survey of the live site (`live.json`):
- the release, the theme (Boost Union), the plugins on the assignments (Solution sheet), and Hebrew;
- the site's time zone and name format;
- courses 2577 and 2561 with their names, ids, format and sections;
- the six assignments ("מטלת בית 1–3", "מטלה 1–3") with their cmids and settings;
- each assignment's participant ids;
- the students with their user ids, and the submissions with their files and times (from `exercises/<ex>/הגשות/`);
- each assignment's grading state as its grading table shows it: the submission records, the grade records with their grade, comments and times, and each feedback file's name (the file itself is a stand-in).

Not mirrored, and why:
- **TomaGrade's plagiarism plugin:** it would send student files to the vendor.
- **Site admin settings the teacher can't see:** Moodle's defaults are kept, except that the EXIF remover is off, as on the live site.
- **Usernames, emails and passwords:** made up. Student addresses are `u<id>@moodle-local.test`. Moodle silently skips addresses under `.invalid`, so with those the check could not see an email.
- **Email delivery:** every email goes to Mailpit (http://127.0.0.1:8025), which relays nothing.
- **A submission the local folders lack** (one in Ex3): `seed-data.ts` names it in a warning.

## Commands
```bash
npx tsx tools/moodle-local/survey.ts         # the LIVE site, read-only (login + GETs): writes .cache/moodle-local/live.json
MOODLE_TAG=v4.5.16 tools/moodle-local/setup.sh   # (re)builds the mirror from live.json (~3.5 min; MOODLE_TAG when the survey saw no release)
npx tsx tools/moodle-local/compare.ts        # surveys the mirror as the live site was surveyed and lists every difference
npx tsx tools/moodle-local/check.ts ex1      # the end-to-end proof of the publisher, on the mirror (below)
docker compose -f tools/moodle-local/docker-compose.yml down -v   # removes the mirror and its data
```
The mirror's logins (the teacher and the admin) are in `.cache/moodle-local/env`. Run the project's tools against the
mirror by setting `GRADER_MOODLE_URL`, `MOODLE_USERNAME` and `MOODLE_PASSWORD` from it. Also set `GRADER_DATA_ROOT` to
a scratch folder, so the real data folders are not touched; with it set, the client refuses the live site.

`compare.ts` should show only the Ex3 submission above. When the live site is upgraded, survey again, then run
setup.sh.

## The sync (the publish's dry run)
`npm run publish -- <ex> --confirm <plan id> --dry-run` (`grader/moodle/dry-run.ts`) reads the live grading tables of
the exercise, read-only, and `sync.php` brings the running mirror in line with them, in seconds:
- the students: their live user ids and names, enrolled, and any other student unenrolled;
- the exercise's assignment in each course: its grading state, as the seed makes it (`state.php`, shared by both).

The sync does not copy the files of a submission made after the last rebuild (that row gets an empty submission record,
which is all a publish reads), or any course or assignment setting. With `--rebuild`, the dry run surveys the live site
again and runs setup.sh instead. A live user id that the mirror's own teacher account holds also needs a rebuild.

## check.ts
It copies the exercise's results, work folder, manual submissions and worksheets into `.cache/moodle-local/check/`,
then:
1. fetches the exercise from the mirror, and compares the folders with the real submissions, byte for byte;
2. publishes in `grade`, then `comments`, then `pdf` mode. After each it checks Moodle's database:
   - every member of every published group has the grade (and the comments, or the PDF);
   - every other grade row is as it was;
   - no grade waits to be mailed (`assign_user_flags.mailed = 0`);
   - a second preview finds nothing left to publish;
3. runs the assign cron: no `mod_assign` notification and no email may appear;
4. runs the control: a quick-grading save without `sendstudentnotifications`, sent around the publisher's client. It
   must produce a notification and an email, which shows the checks above would see one.

It publishes the groups that are ready, so the exercise needs graded, checked groups whose members are resolved. It
writes grades into the mirror: rebuild the mirror with setup.sh before running it again.
