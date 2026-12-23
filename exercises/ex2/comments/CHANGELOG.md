# Exercise 2 comments table – versions

Each version is a file in this folder; `../comments.ts` selects the active one.
Comment numbers 1+ belong to this table, 101+ to the shared procedure table (`grader/procedure-comments.ts`), 201+ to comments added by hand.
Once grading has started, a version is frozen: append new comments in a new version instead of editing.

## v1 (draft)

First table: 43 comments in five sections (questions 1–5, 20 points each). Eight kinds per question (`grader/queries/comments.ts`): `MISSING`, `ERROR`, `FORBIDDEN` (automatic) and `COLUMNS`, `DUPLICATES`, `CONDITION`, `JOIN`, `LOGIC` (AI suggestions); question 1's are counted per part (א/ב/ג), up to its 20 points. Then `Q5_NO_OUTER_JOIN` (automatic) and the 0-point notes `OTHER_DIALECT` and `OCR_SOURCE`. Every deduction is 1 point (question 1: per part, at most 3); the notes are 0. Not frozen until the grader signs it off (`docs/signoff/ex2.md`).
