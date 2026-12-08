# SQL Assignment Checker

Grades SQL database exercises (Ex1: ERD, 3NF tables, constraints and SQL Server DDL submitted as PDF). It runs the students' DDL on SQL Server in Docker, asks Claude Code for judgment-call suggestions, and serves a Hebrew RTL GUI (default port 5180) where the grader accepts or rejects suggestions and copies grades into Moodle by hand. Nothing is sent to Moodle.

## Prerequisites

- Node.js >= 20.12
- Python 3 (for sqlglot)
- Docker (SQL Server container)
- poppler-utils
- tesseract with the Hebrew language data (`heb`)
- libreoffice
- Claude Code CLI (`claude`)

Copy `.env.example` to `.env` and fill in `MSSQL_SA_PASSWORD` (and optionally `GUI_PORT`).

## npm scripts

- `npm run grade` - grade an exercise (`tsx grader/cli.ts`)
- `npm run report` - build reports (`tsx grader/report.ts`)
- `npm run calibrate -- <exercise>` - per comment, how many AI suggestions were accepted, rejected or are pending in the grades tab (`tsx grader/calibrate.ts`)
- `npm run selftest` - run the self-tests (Playwright project `selftest`)
- `npm run gui` - start the grading GUI on http://127.0.0.1:5180, for this machine only. `npm run gui -- --lan` also serves it to the network: the GUI has no login, so everyone on that network can read the students' data and edit grades.
- `npm run db:up` / `npm run db:down` - start / stop SQL Server in Docker
- `npm run setup:py` - create `.venv` and install `requirements.txt`
