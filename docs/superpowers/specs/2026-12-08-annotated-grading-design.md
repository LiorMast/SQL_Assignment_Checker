# Grading on the submission file – design

## Context

Today the grades tab shows a submission only as a "פתיחת ה-PDF" link (browser viewer in a new tab); comments and AI
suggestions live in a list, detached from the document. The grader grades on a Galaxy Tab S6 Lite (S Pen) through
`npm run gui -- --lan` (the start script). They want:

1. A grading view where they go through the submissions one by one and mark up the submission file itself.
2. The AI's suggestions shown on the page, at the place they refer to.
3. A button that sends the file to the tablet's Samsung Notes over adb and later pulls the handwritten copy back.

Decisions the grader made:
- **Purpose: both.** Marks help while grading, *and* an annotated PDF can be exported for students (the grader uploads
  it to Moodle by hand; nothing in the app sends anything).
- **Tools on the page:** comment pins, S Pen ink, highlight boxes (no free-text sticky notes).
- **Tablet:** Samsung Notes; the **clean original** is pushed; the handwritten PDF is **pulled back** and becomes the
  background layer; comment pins/boxes/ink from the GUI stay editable on top and are combined at export.

## Design

### Showing the document — server-side images, no pdf.js
- Pages are rasterised with poppler's `pdftoppm` (already a prerequisite) at 200 dpi PNG, lazily per page, cached in
  `.work/<ex>/<id>/render/<layer>-<sha8>-p<N>.png` (`layer` = `main` | `tablet`; the hash of the source file in the name
  invalidates a re-pulled tablet copy). Word boxes per page come from `pdftotext -bbox-layout -f N -l N`, cached next to
  them as JSON. Reuse `run()` from `grader/prepare/pdf.ts` (execFile, no shell).
- Why not pdf.js: a new dependency, worker bundling, and it executes untrusted student PDFs in the app's origin
  (CVE-2024-4367 class). Images + an SVG overlay are enough for pins/boxes/ink. Trade-off: zoom past ~2× gets soft.

### Where it lives — a "document" view of the grades tab
- Route `#/ex/:ex/grades/:group/doc` (add a 5-segment route in `gui/client/main.ts`; `exercisePage` passes the view on)
  — used only for a reload or a link. Entered from a "בדיקה על הקובץ" button on each group and a toggle in the grades
  tab header.
- It is a mode of the existing grades tab so it shares **one** session: `GradesModel`, `GradesSync` (saving,
  conflicts, remote edits), undo/redo, the comments pool, and the list's filter/sort for prev/next.
  "סימון כנבדק ומעבר לבאה" works the same.
- Navigation inside the tab (list ↔ document, prev/next) must **not** go through the router: `main.ts` re-renders the
  whole route on every `hashchange` (`main.ts:84,119`), which would drop the filter/sort state and the undo stack. It
  updates the address with `history.replaceState`, the way `setOpen` already does (`page.ts:378-379`). So Android's
  back gesture leaves the tab rather than stepping back through groups.
- Refactor first (no near-copies): move `groupBody` and its helpers (`reviewSection`, `noteRow`, `flagRow`,
  `removedRow`, `adder`, `gradeLine`, `copyFeedback`) out of the `mountTab` closure in `gui/client/grades/page.ts` into
  `gui/client/grades/group-body.ts`, taking `{ model, ops, after, pool, checkAndNext }`. The list view and the document
  view both call it.
- Layout: pages scroll vertically in the main area; the group's panel (the same group body) sits beside it,
  collapsible; in portrait it becomes a bottom sheet. Top bar: prev / group name + grade / next, tool picker, zoom
  (fit width, +, −), "undo mark", layer toggle (original / tablet copy), export, tablet buttons. Big touch targets.

### Marks (stored per submission, separate from grade-edits.json)
- File: `manual-submissions/<ex>/annotations/<subId>.json` (hand work → must survive re-prepare; `results/` and `.work/`
  don't). Add `'annotations'` to the skip list in `grader/prepare/collect.ts` (it currently warns on any non-digit name).
  Add path helpers to `grader/paths.ts` (`annotationsDir`, `marksFile`, `tabletCopyFile`).
- Schema `{ version: 1, tablet?: { pushedAt, pulledAt?, sha256? }, marks: Mark[] }`, coordinates normalised
  0..1 of the page, `page` 1-based:
  - `{ id, kind: 'pin', page, x, y, no }` — a comment's location (`no` = any comment number: table 1+, procedure 101+,
    hand-added 201+).
  - `{ id, kind: 'box', page, x, y, w, h, no? }` — highlight, optionally tied to a comment.
  - `{ id, kind: 'ink', page, color, width, points: number[] }` — flattened x,y,pressure triples (S Pen pressure scales
    `width` per point), rounded to 4 decimals, lightly simplified. Fixed now because the file is lasting hand work.
- The deduction stays in `grade-edits.json`: placing a pin/box for a comment the group doesn't have calls the existing
  `ops.add(name, no)`. Deleting a pin only removes the location (the flag is removed from the panel, as today). Pins
  whose flag was removed render faded and are left out of the export.
- **A pending AI suggestion is only ever accepted by its explicit אישור button** (hard rule: it costs nothing until
  accepted). Dragging its pin, or choosing it in the pin picker, only stores its location; the pin stays dashed until
  accepted.
- API (all mutating routes already need `X-Grader` via `checkRequest`): `PUT …/submissions/:id/marks/:markId` (upsert)
  and `DELETE …/marks/:markId`; read-modify-write with `writeFileAtomic` (`grader/files.ts`), validated server-side
  (like `editsProblem`). The server broadcasts `{ type: 'changed', what: 'marks', exercise, id }` (extend `GuiEvent`
  in `gui/events.ts`) so another open device reloads that submission's marks. Op-level writes with unique ids mean two
  devices never overwrite each other's marks.
- "Undo mark" in the toolbar: a local stack of inverse ops (pen users need "undo last stroke"); separate from the
  grade-edits undo. One gesture is undone whole: undoing a pin that added a flag also removes that flag
  (`ops.remove`) if it is still there and unchanged, so a pen mis-tap never leaves a hidden deduction.

### AI suggestions (and automatic comments) on the page
- New `gui/doc/anchors.ts`: `anchorFor(pageWords, pageHint, quotes) → { page, x, y, found }`.
  - AI suggestion: page = `suggestion.page`; quotes = text inside `"…"`/`“…”`, else the evidence after `עמ' N:`.
  - Automatic flag: pages = the extract's section pages (`extract.json` `sections[].kind`; map comment section
    `erd→erd`, `nf→tables`, `constraints→constraints`, `ddl→ddl`); quotes = the flag's `detail` (table/column names).
  - Matching: tokenise (letters/digits, case-folded, normalised like `grader/text.ts` `cleanText`), find the window of
    words on the page with the most tokens in order; accept at ≥2 tokens and ≥60%; anchor at the start of the matched
    line. Otherwise (no match, OCR page, ERD image) the pin goes in the page margin, stacked.
  - `mergeByKey` (`grader/ai/review.ts:128-141`) joins a repeated key's evidence as "a; b" and keeps the first page:
    split the evidence on "; " and try each part; one anchor per comment number.
  - No AI re-run and no prompt change: `review.json` already has `page` + `evidence`.
- A stored pin with the same `no` overrides the computed anchor (dragging an AI pin stores it).
- Look: pending AI = dashed outline + "AI" badge; tapping opens a card with text/detail/evidence/reason and
  אישור/דחייה (the same `ops` as `gui/client/grades/suggestions.ts`). Accepted = solid pin. Rejected = hidden on the page
  (still listed in the panel).
- Server: `GET /api/exercises/:ex/submissions/:id/doc` → `{ pages: [{ page, width, height, source }], layer: 'main' |
  'tablet', tablet?, marks, anchors: Record<no, { page, x, y, found }> }`. Page images:
  `GET …/submissions/:id/doc/:layer/:page.png` (renders on demand; validated ints; served via `serveFile`).

### Pen, touch and zoom (Galaxy Tab S6 Lite)
- Pointer Events: `pointerType === 'pen'` draws (pressure → width), finger scrolls/pans. While the pen tool is active the
  overlay needs `touch-action: none` (Chrome treats pen like touch for gestures), so one-finger drag scrolling over the
  overlay is done in code. Eraser tool deletes the touched stroke/box; the S Pen side button (`buttons & 2`) erases too.
- Pin tool: tap the page → comment picker (the existing comments-table search from `adder`, plus the group's pending
  AI suggestions on top). Box tool: drag a rectangle → optional comment.
- Zoom: fit-width plus +/− (CSS scale of the 200-dpi images).

### Export — annotated PDF for the student (Chromium via Playwright)
- `gui/doc/export.ts`: builds an HTML document — each page = page image (tablet copy if pulled, else original) + SVG of
  boxes, ink, and pins (number badge + the comment's text in a callout) for the group's **current** flags only (stored
  pins, plus computed anchors of accepted AI / automatic flags) — and a last page with the feedback (`feedbackText`
  from `grader/grade.ts`: grade, comments, points, details). Never pending/rejected AI suggestions, review reasons or
  grader notes. Printed with `chromium` from `@playwright/test` (browsers already installed), `@page` size per page.
- Trade-off: exported pages are images (text not selectable); Hebrew/RTL renders correctly. pdf-lib was rejected:
  two new deps and hand-made RTL for Hebrew.
- Output: `results/<ex>/annotated/<group>.pdf`, downloaded from the document view's "ייצוא PDF מוער" button (generated
  on click). Bulk export of all groups is out of scope for now.

### Tablet round trip (adb + Samsung Notes)
- `gui/tablet.ts`: adb via `execFile` (no shell); binary from `GRADER_ADB_BIN` or `adb` (tests use a fake, like
  `grader/ai/fake-claude.ts`). Exactly one device in `adb devices` state `device`, else a Hebrew message (none /
  unauthorized / several). USB, or wireless debugging paired once by hand (`adb pair`, `adb connect`), documented.
  Device paths are built only from validated exercise keys and `SUBMISSION_ID` (`/^m?\d{3,9}$/`), so `adb shell`'s
  string join can't be injected.
- `POST …/submissions/:id/tablet/push`: push the clean `main.pdf` to `/sdcard/Documents/Grading/<ex>-<id>.pdf`, record
  `tablet.pushedAt`, then open it in Samsung Notes (`am start -a android.intent.action.VIEW -t application/pdf -p
  com.samsung.android.app.notes -d <uri>`; the URI form — file:// vs a MediaStore content:// — is settled by the spike).
  If opening fails, the answer says where the file is so it can be opened from My Files.
- `POST …/tablet/pull`: candidates = the pushed file if its mtime moved, plus `*<ex>-<id>*.pdf` under the folder(s)
  Samsung Notes exports to (from the spike), newer than `pushedAt`; take the newest, `adb pull` to a temp file, check
  it with `pdfinfo`, move to `manual-submissions/<ex>/annotations/<id>.tablet.pdf`, record `pulledAt`/sha, broadcast.
- `DELETE …/tablet`: drop the tablet copy (back to the original).
- `GET /api/tablet`: adb installed? device state — shown next to the tablet buttons.
- The tablet copy becomes the view's background layer (toggle to see the original) and the export's base. If its page
  sizes/aspect differ from the original, marks are still placed by normalised coordinates; if its page count differs,
  extra pages are shown/exported after the GUI-marked ones.

### Not in scope
Bulk export; uploading anything to Moodle; free-text sticky notes; per-pin automatic point counting for per-item
comments (points stay as the grader sets them in the panel); a "student's PDF was replaced" warning (Word submissions
get a new `main.pdf` from LibreOffice on every prepare, so a hash check would fire falsely); `adb reverse` for using the
GUI over USB instead of `--lan` (easy follow-up).

## Steps

The tablet step (6) waits for the spike, which needs the grader with the tablet connected; steps 1–5 don't depend on it.

0. **Spike on the real tablet (needs the grader and the tablet):** `sudo apt install adb`, enable USB debugging, note
   the Android/One UI version, then check by hand: (a) whether and with which `am start` URI form (file:// or a
   MediaStore content://) a pushed PDF opens in Samsung Notes; (b) how Samsung Notes saves it back (overwrite vs
   "Save as file → PDF"), the folder and file name it uses; (c) the page sizes/count of the saved PDF (`pdfinfo`) vs the
   original — if Notes pads or reshapes pages, the tablet copy is shown as its own layer instead of under the marks.
   Record the answers in the spec; they fix the push/pull details.
1. Save this design as `docs/superpowers/specs/2026-12-08-annotated-grading-design.md`, then write the step-by-step
   implementation plan (writing-plans). Widen the selftest pattern in `playwright.config.ts:26` (today only
   `gui/<file>.selftest.spec.ts`, not subfolders) so the new `gui/doc/*.selftest.spec.ts` actually run.
2. Refactor `gui/client/grades/page.ts` → `group-body.ts`; selftests must stay green.
3. Server: `gui/doc/render.ts` (images + word boxes), `gui/doc/anchors.ts`, `gui/doc/marks.ts`, routes in
   `gui/api/doc.ts`, `GuiEvent` 'marks', paths, `collect.ts` skip.
4. Client: `gui/client/doc/` (view, page renderer + overlay, tools, AI pin card), route + entry buttons, CSS in
   `gui/public/app.css`.
5. Export (`gui/doc/export.ts` + route + button).
6. Tablet (`gui/tablet.ts`, `gui/api/tablet.ts`, buttons + status).
7. Docs: CLAUDE.md (prerequisite adb, data layout `annotations/`), `manual-submissions/README.md`.

## Verification
- `npx tsc --noEmit`; `npm run selftest` (all green, including the existing UI tests after the refactor).
- New selftests (fake AI/Moodle style, temp data root via `gui/test-server.ts`):
  - `gui/doc/anchors.selftest.spec.ts`: quote found → position on the right line; English DDL quote; Hebrew evidence
    with `עמ'`; no match / OCR page → margin.
  - `gui/doc/marks.selftest.spec.ts`: upsert/delete, validation, the `changed` event, `collect()` ignores `annotations/`.
  - API/UI (`gui/ui.selftest.spec.ts` style): open the document view, page images load, place a pin → the flag appears
    in the panel and grade-edits.json; accept an AI pin; draw a stroke (pen pointer events) and undo it; prev/next.
  - Export: the PDF has pages + 1 (`pdfinfo`), and pending suggestions are absent from its HTML.
  - Tablet with a fake adb (`GRADER_ADB_BIN`): no device / one device; push runs push + am start with the expected
    args; pull picks the newest matching file and stores it; a bad PDF is refused.
- Manual, on the S6 Lite over `--lan`: open a real submission (e.g. 304950, 5 AI suggestions), check the AI pins land on
  pages 2/4/7, draw with the S Pen while finger-scrolling, push to Samsung Notes, handwrite, save, pull, see the
  handwriting under the pins, export and open the PDF.

## Approaches considered

- **Rendering:** server-side page images with poppler + an SVG overlay (chosen: no new dependency, student PDFs never
  run in the browser) vs pdf.js in the browser (crisp zoom and a text layer, but a new dependency, worker bundling and
  untrusted PDFs executed in the app's origin).
- **Export:** Chromium (already installed for Playwright) printing page images + overlays to PDF (chosen: Hebrew and RTL
  correct; pages become images) vs pdf-lib drawing on the original vector PDF (keeps text selectable, but two new
  dependencies and hand-made RTL for Hebrew).
- **Where the view lives:** a mode of the grades tab sharing its session (chosen: one model, one sync, one undo stack, the
  list's filter for prev/next) vs a separate tab with its own session (duplicates loading and saving of the grade edits).
- **Tablet copy:** clean original pushed, handwriting pulled back as a background layer under editable GUI marks (the
  grader's choice) vs a stamped copy that becomes the final student file (GUI changes after the push would be lost).

## Spike results (tablet)

Run on 2026-12-08 with a generated two-page test PDF (no student data), over USB.

- Device: Galaxy Tab S6 Lite SM-P613, Android 14, One UI 6.1; `adb devices -l` lists it as `model:SM_P613`.
- Opening: `am start -a android.intent.action.VIEW -t application/pdf -p com.samsung.android.app.notes -d file:///sdcard/Documents/Grading/<name>.pdf`
  works: Samsung Notes opens it in its PDF reader (`PdfWriterActivity`). The file:// form is enough; no MediaStore
  content:// URI is needed.
- Saving: writing on the PDF (the edit icon) and saving **overwrites the pushed file in place**: same path, newer
  modification time, larger file. No copy appears elsewhere.
- The saved PDF keeps the original's page count and page sizes (A4 stayed 595.92 × 842.88 pt), with the ink in the
  page content: the GUI's marks line up over it.
- `adb push` keeps the local file's modification time; `date +%s`, and `stat -c %Y:%n` with a glob, work on the device's
  shell. A glob that matches nothing makes `stat` exit 1.
- So the defaults stand: `OPEN_URI = file`, `PUSH_DIR = /sdcard/Documents/Grading`. `SAVED_DIRS` also looks in
  `/sdcard/Documents` and `/sdcard/Download`, for a "save as" copy.
