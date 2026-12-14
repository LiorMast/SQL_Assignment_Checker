# Exercise 1 comments table – versions

Each version is a file in this folder; `../comments.ts` selects the active one.
Comment numbers 1+ belong to this table, 101+ to the shared procedure table (`grader/procedure-comments.ts`), 201+ to comments added by hand.
Once grading has started, a version is frozen: append new comments in a new version instead of editing.

## v1 (draft)

First table: 26 comments in four sections (ERD 30, tables in 3NF 20, constraints 15, DDL 35). Not frozen until the grader signs it off (`docs/signoff/ex1.md`).

Still a draft, comments 27–30 appended for the fact-sheet review (numbers 1–26 unchanged): `ERD_REDUNDANT_ENTITY`, `ERD_WRONG_RELATIONSHIP`, `NF_MISSING_TABLE`, `DDL_MISSING_CONSTRAINT` (all `ai`).
