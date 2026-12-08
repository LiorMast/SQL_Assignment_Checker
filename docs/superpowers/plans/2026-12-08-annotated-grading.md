# Grading on the Submission File – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A document view in the grades tab that shows each submission's pages and lets the grader do several things on them: place comment pins, boxes and S Pen ink; accept or reject AI suggestions pinned where they apply; export an annotated PDF for the student; and send the file to Samsung Notes and back over adb.

**Architecture:** The server turns PDF pages into images and word boxes with poppler (`gui/doc/render.ts`), places AI and automatic comments on pages (`gui/doc/anchors.ts`), and keeps the marks for each submission in `manual-submissions/<ex>/annotations/<id>.json` (`gui/doc/marks.ts`). The browser draws the marks over the page images in a new mode of the existing grades tab, so it shares `GradesModel`/`GradesSync`. The annotated PDF is exported by printing HTML with Playwright's Chromium. The tablet round trip runs adb through `execFile`.

**Tech Stack:** TypeScript 7, `node:http`, esbuild-bundled browser code (no framework), poppler (`pdfinfo`, `pdftoppm`, `pdftotext`), `@playwright/test` (Chromium for export, and the test runner), adb.

**Spec:** `docs/superpowers/specs/2026-12-08-annotated-grading-design.md`

## Global Constraints

- No new npm dependencies.
- Text the grader or students see is Hebrew. CLI output and code comments are English.
- Nothing sends anything to students or Moodle. The export only writes `results/<ex>/annotated/<group>.pdf`.
- A pending AI suggestion is accepted **only** by its explicit אישור button. Dragging or placing its pin stores a location only. Pending and rejected suggestions, review reasons and grader notes never appear in an exported PDF.
- Data paths come only from `grader/paths.ts` helpers. External tools run through `run()` (`grader/prepare/pdf.ts`) or `execFile`, never through a shell.
- Student PDFs are never parsed or run in the browser: the browser only gets PNG page images.
- Mutating routes are POST/PUT/DELETE, so `checkRequest` requires `X-Grader`. No GET has side effects beyond render caches.
- Mark ids come from `crypto.getRandomValues`, because `crypto.randomUUID` is unavailable on `http://<LAN IP>` (the tablet uses `--lan`). The server accepts ids matching `/^[a-z0-9]{8,32}$/`.
- Coordinates are normalised to 0..1 of the page, and `page` is 1-based.
- The grades tab's navigation (list ↔ document, prev/next) uses `history.replaceState`, never `location.hash =`. `gui/client/main.ts` re-renders the whole route on every `hashchange`.

## Review Focus

1. **A group with no `main.pdf`** (an error, or not a PDF). The document view says "אין קובץ PDF להגשה זו", and the comments panel and prev/next still work. Test in Task 6.
2. **A long PDF (30+ pages).** Images load lazily, one render per page on demand. Two requests for the same page at once start one `pdftoppm`. Test in Task 3.
3. **Marks changed on another device** (the tablet and the PC both open). The `marks` event reloads that submission's marks without dropping a stroke that is still being drawn. Test in Task 7.
4. **A re-prepare wipes `.work/`** (the render cache). Pages render again, and the marks survive because they live in `manual-submissions/`. Test in Task 5.
5. **A stored pin whose comment was removed from the group.** It shows faded, it is left out of the export, and deleting it doesn't touch grade-edits.json. Tests in Task 7 and Task 8.

---

## File Structure

| File | Responsibility |
|------|----------------|
| `gui/shared/doc.ts` (new) | Types shared by server and client (`Mark`, `MarksFile`, `Anchor`, `DocInfo`…), `markProblem`, `inkSvg`, `boxSvg` |
| `gui/doc/marks.ts` (new) | Load/save the marks file of a submission (atomic, validated) |
| `gui/doc/render.ts` (new) | Page sizes, page PNGs, word boxes (poppler), cached in `.work/<ex>/<id>/render/` |
| `gui/doc/anchors.ts` (new) | Where each AI suggestion / automatic flag sits on the page |
| `gui/doc/doc-info.ts` (new) | Builds `DocInfo` for a submission (pages, layer, marks, anchors); shared by the API and the export |
| `gui/doc/export.ts` (new) | The annotated PDF (HTML → Chromium) |
| `gui/api/doc.ts` (new) | Routes: doc info, page images, marks, export |
| `gui/tablet.ts` (new), `gui/api/tablet.ts` (new), `gui/fake-adb.ts` (new) | adb round trip, its routes, the test fake |
| `gui/client/grades/group-body.ts` (new) | The group's panel, moved out of `page.ts` (list and document views use it) |
| `gui/client/doc/view.ts` (new) | The document view: layout, toolbar, prev/next, the panel |
| `gui/client/doc/pages.ts` (new) | Page images + SVG overlay + pin elements for one submission |
| `gui/client/doc/tools.ts` (new) | Pointer handling: pin, box, pen, eraser, drag, finger scroll |
| `gui/client/doc/marks-store.ts` (new) | Client copy of the marks, saves to the server, the mark undo stack |
| `gui/client/doc/picker.ts` (new) | The comment picker popover used by the pin and box tools |
| Modified | `gui/client/grades/page.ts`, `gui/client/main.ts`, `gui/client/pages/exercise.ts`, `gui/events.ts`, `gui/server.ts`, `grader/paths.ts`, `grader/prepare/collect.ts`, `playwright.config.ts`, `gui/public/app.css`, `CLAUDE.md`, `manual-submissions/README.md` |

---

### Task 0: Tablet spike (manual, with the grader and the tablet)

Not code. Tasks 1–8 don't depend on it, and Task 9 does.

- [ ] **Step 1:** The grader runs `sudo apt install adb`, enables Developer options → USB debugging on the tablet, connects it over USB and accepts the prompt. `adb devices` lists one device as `device`. Record `adb shell getprop ro.build.version.release` and the One UI version.
- [ ] **Step 2:** `adb push <some submission>/main.pdf /sdcard/Documents/Grading/ex1-304950.pdf`, then try in order:
  - (a) `adb shell am start -a android.intent.action.VIEW -t application/pdf -p com.samsung.android.app.notes -d file:///sdcard/Documents/Grading/ex1-304950.pdf`
  - (b) the MediaStore form: get the id with `adb shell content query --uri content://media/external/file --projection _id --where "_data='/sdcard/Documents/Grading/ex1-304950.pdf'"`, then `am start … -d content://media/external/file/<id> --grant-read-uri-permission`.

  Record which form opens the PDF in Samsung Notes.
- [ ] **Step 3:** Write on a page in Samsung Notes and save the way a grader would. Record whether it overwrites the pushed file or saves a new file, and if a new file, its folder and its name (`adb shell ls -lt /sdcard/Documents /sdcard/Download …`).
- [ ] **Step 4:** Pull the saved file and compare `pdfinfo -f 1 -l 99` page sizes and the page count with the original.
- [ ] **Step 5:** Fill in "Spike results (tablet)" in the spec with all of the above.

---

### Task 1: Move the group panel out of `page.ts`

**Files:**
- Create: `gui/client/grades/group-body.ts`
- Modify: `gui/client/grades/page.ts:405-720` (the `groupBody` … `copyFeedback` functions inside `mountTab`)

**Interfaces:**
- Produces:
  ```ts
  export interface GroupBodyDeps {
    model: GradesModel;
    ops: GradesModel['ops'];
    /** As page.ts's `after`: call with what an op returned and the group's name. */
    after(changed: boolean, name?: string): void;
    pool: Pool;
    checkAndNext(name: string): void;
    /** One submission panel per submission id, kept across redraws (page.ts's `panelFor`). */
    panelFor(g: GroupView): HTMLElement;
  }
  export function groupBody(g: GroupView, deps: GroupBodyDeps): HTMLElement;
  /** The adder's search: comments matching a number prefix ("#12", "12") or text, without `exclude`, at most `limit`. */
  export function searchComments(comments: Comment[], query: string, exclude: Set<number>, limit?: number): Comment[];
  ```

- [ ] **Step 1:** Move `groupBody`, `panelFor`'s use, `reviewSection`, `noteRow`, `flagRow`, `removedRow`, `adder`, `gradeLine` and `copyFeedback` into `group-body.ts` unchanged in behaviour. They take `deps` instead of closing over `mountTab`. Pull the adder's filter/sort (page.ts lines 620-624) into `searchComments` and call it from `adder`. `page.ts` keeps `panels`/`panelFor`, `checkAndNext` and `after`, and passes them in.
- [ ] **Step 2:** Run `npx tsc --noEmit && npx playwright test --project=selftest gui/ui.selftest.spec.ts`. Expected: no type errors, all UI tests pass (same count as before the move).
- [ ] **Step 3:** Commit: `refactor: move the grades tab's group panel into group-body.ts`.

---

### Task 2: Shared doc types and the marks file

**Files:**
- Create: `gui/shared/doc.ts`, `gui/doc/marks.ts`, `gui/doc/marks.selftest.spec.ts`
- Modify: `grader/paths.ts` (helpers), `grader/prepare/collect.ts:40` (skip `annotations`), `playwright.config.ts:26` (pattern), `manual-submissions/README.md`, `CLAUDE.md` (data layout line)

**Interfaces:**
- Produces (`gui/shared/doc.ts`):
  ```ts
  export type Layer = 'main' | 'tablet';
  export interface PinMark { id: string; kind: 'pin'; page: number; x: number; y: number; no: number }
  export interface BoxMark { id: string; kind: 'box'; page: number; x: number; y: number; w: number; h: number; no?: number }
  /** points: flattened x,y,pressure triples (0..1 each), 4 decimals. width: stroke width as a fraction of the page width. */
  export interface InkMark { id: string; kind: 'ink'; page: number; color: string; width: number; points: number[] }
  export type Mark = PinMark | BoxMark | InkMark;
  export interface TabletState { pushedAt: string; pulledAt?: string; sha256?: string }
  export interface MarksFile { version: 1; tablet?: TabletState; marks: Mark[] }
  export interface Anchor { page: number; x: number; y: number; found: boolean }
  export interface DocPage { page: number; width: number; height: number }   // PDF points
  /** pages: main.pdf's; tabletPages: the tablet copy's (when pulled); layer: the one shown first (tablet when pulled). */
  export interface DocInfo { pdf: boolean; layer: Layer; pages: DocPage[]; tabletPages?: DocPage[]; marks: Mark[]; tablet?: TabletState; anchors: Record<string, Anchor> }
  export const MARK_ID = /^[a-z0-9]{8,32}$/;
  export const INK_COLORS = ['#d9480f', '#1c7ed6', '#2b8a3e'] as const;
  export function markProblem(value: unknown): string | undefined;
  /** SVG markup (a <g> of round-capped <line>s; each segment's width = width·W·(0.4 + pressure)) in a W×H viewBox. */
  export function inkSvg(mark: InkMark, W: number, H: number): string;
  export function boxSvg(mark: BoxMark, W: number, H: number): string;
  ```
- Produces (`grader/paths.ts`): `annotationsDir(ex)`, which is `manualDir(ex)/annotations`; `marksFile(ex, id)`, which is `…/annotations/<id>.json`; `tabletCopyFile(ex, id)`, which is `…/annotations/<id>.tablet.pdf`.
- Produces (`gui/doc/marks.ts`): `loadMarks(ex, id): MarksFile` (an empty `{version:1, marks:[]}` when missing; throws `HttpError(500,'קובץ הסימונים פגום')` on a bad file), `upsertMark(ex, id, mark: Mark): MarksFile`, `deleteMark(ex, id, markId: string): MarksFile`, `setTablet(ex, id, tablet: TabletState | undefined): MarksFile`. Each one reads, changes and `writeFileAtomic`s synchronously, with no `await` in between.

- [ ] **Step 1: Write the failing tests** in `gui/doc/marks.selftest.spec.ts` (temp `GRADER_DATA_ROOT` set before the import, as the other selftests do):
  ```ts
  test('upsert adds, then replaces by id', …) // upsertMark(pin a) → marks.length 1; upsertMark({...a, x: .5}) → length 1, x .5
  test('delete removes only that id', …)
  test('markProblem refuses bad marks', …) // id 'A!'; page 0; x 1.2; kind 'note'; ink points length not a multiple of 3; color not in INK_COLORS; pin without no → each a string
  test('a corrupt file is a 500, not a crash', …)
  test('collect() ignores annotations/', …) // mkdir manual-submissions/ex1/annotations → collect('ex1', warnings) → warnings has no 'annotations'
  test('inkSvg scales and widens with pressure', …) // points [0,0,0, 1,1,1], width .01, W=100,H=200 → contains x2="100" y2="200" and stroke-width="1.4"
  ```
- [ ] **Step 2:** Widen `playwright.config.ts` so the selftest pattern also matches `gui/<dir>/x.selftest.spec.ts`: `gui\/(?:[^/]+\/)?[^/]+\.selftest`. Run `npx playwright test --project=selftest gui/doc/marks.selftest.spec.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement `gui/shared/doc.ts`, `gui/doc/marks.ts` and the paths. Add `|| e.name === 'annotations'` to the skip in `collect.ts`. Add one line each to `manual-submissions/README.md` (Hebrew) and to `CLAUDE.md`'s data list: `annotations/<id>.json` (marks) and `<id>.tablet.pdf` (pulled from the tablet).
- [ ] **Step 4:** Run the same test plus `grader/prepare/prepare.selftest.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: marks file for annotating submissions`.

---

### Task 3: Page images and word boxes

**Files:**
- Create: `gui/doc/render.ts`, `gui/doc/render.selftest.spec.ts`
- Modify: `gui/test-fixtures.ts` (add `textPdf`)

**Interfaces:**
- Consumes: `run(cmd, args)` from `grader/prepare/pdf.ts`; `sha256` from `grader/files.ts`; `Layer`, `DocPage`.
- Produces:
  ```ts
  /** One line of words; box normalised to the page. Hebrew words are un-reversed (see Step 3). */
  export interface Line { x0: number; y0: number; x1: number; y1: number; words: string[] }
  export const RENDER_DPI = 200;
  export const renderDir = (ex: string, id: string) => path.join(workDir(ex), id, 'render');
  export function pdfPages(pdf: string): Promise<DocPage[]>;                      // `pdfinfo -f 1 -l 9999` "Page N size: W x H pts"
  export function renderPage(pdf: string, dir: string, layer: Layer, page: number): Promise<string>; // PNG path
  export function pageLines(pdf: string, dir: string, layer: Layer, page: number): Promise<Line[]>;
  ```
- Produces (`gui/test-fixtures.ts`): `textPdf(page: Page, html: string): Promise<Buffer>`, which runs `page.setContent(html)` then `page.pdf({ format: 'A4' })`.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('sizes of every page', …)            // textPdf of 2 pages (CSS page-break) → pdfPages → length 2, width≈595, height≈842 (±1)
  test('renders a page once, then from cache', …) // renderPage twice → same path, PNG signature, mtime unchanged on 2nd call
  test('one pdftoppm for concurrent requests', …) // Promise.all of 5 renderPage(same page) → 1 file, all 5 resolve to it
  test('a page beyond the last is refused', …)    // renderPage(…, 3) on a 2-page PDF rejects
  test('word lines with Hebrew in reading order', …) // html "<p>CREATE TABLE Trip</p><p dir=rtl>טבלת נהגים</p>" → a line with words [CREATE,TABLE,Trip]; a line whose words include 'טבלת' and 'נהגים'; all boxes within 0..1
  ```
- [ ] **Step 2:** Run `npx playwright test --project=selftest gui/doc/render.selftest.spec.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. File names are `<layer>-<sha8 of the PDF>-p<N>.png` and `.lines.json`. Hash the PDF once per call (it's small). `pdftoppm -r 200 -png -singlefile -f N -l N pdf <base>`. `pdftotext -bbox-layout -f N -l N pdf -`: parse `<page width height>`, `<line …>` and `<word …>text</word>` with regexes and decode `&amp;&lt;&gt;&quot;&#39;`. Un-reverse a word made only of Hebrew letters and Hebrew punctuation (`/^[֐-׿"'׳״]+$/` → reverse its characters). poppler's bbox output gives Hebrew words character-reversed in visual order (seen on `.work/ex1/304950` page 4). Keep a module-level `Map<string, Promise<string>>` of in-flight renders, keyed by output path. Check `page` against `pdfPages` first.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: render submission pages and word boxes with poppler`.

---

### Task 4: Anchors – where a comment sits on the page

**Files:**
- Create: `gui/doc/anchors.ts`, `gui/doc/anchors.selftest.spec.ts`

**Interfaces:**
- Consumes: `Line` (Task 3), `Anchor` (Task 2).
- Produces:
  ```ts
  export interface AnchorRequest { no: number; segments: { page: number; text: string }[] }
  /** "עמ' 2: a. עמ' 4: b" → [{page:2,text:'a.'},{page:4,text:'b'}]; text before any marker gets `page`; also split on "; ". */
  export function evidenceSegments(evidence: string, page: number | undefined): { page: number; text: string }[];
  /** Lower-cased letter/digit runs (\p{L}\p{N}), gershayim and quotes removed inside words, length ≥ 2. */
  export function tokens(text: string): string[];
  /** For each request: the first segment that matches on its page, else a margin slot on its first segment's page. */
  export function placeAnchors(requests: AnchorRequest[], linesOf: (page: number) => Line[] | undefined): Record<string, Anchor>;
  ```
- Matching rule (decided here): score windows of 1–3 consecutive lines on the page, using a **bag** of tokens, not their order (in bbox output Hebrew word order is visual). Score = number of distinct segment tokens in the window. The best window wins, earliest on ties. Accept when `score ≥ 2 && score ≥ 0.5 × min(|distinct tokens|, 6)`. The anchor is at `(min(0.97, firstMatchedLine.x1 + 0.01), firstMatchedLine.y0)` of the window's first line that has a matched token. Margin slots: `x = 0.97`, `y = 0.05 + 0.07 × k` for the k-th unmatched anchor on that page (k from 0), with `found: false`.

- [ ] **Step 1: Write the failing tests** (synthetic `Line`s, no PDF):
  ```ts
  test('segments by page marker', …)  // evidenceSegments(`עמ' 4: "x y"; עמ' 2: "z w"`, 4) → [{4,'"x y"'},{2,'"z w"'}]
  test('English DDL quote finds its line', …) // lines: [CREATE TABLE Driver], [CREATE TABLE Trip (tripID int] → evidence 'עמ\' 7: "CREATE TABLE Trip"' → y0 of line 2, found
  test('Hebrew evidence, visual word order', …) // line words ['נסיעה','טבלת'] (reversed order) ; evidence 'טבלת נסיעה חסרה' → found on that line
  test('gershayim inside words', …)   // tokens('מספר יצרן (מ"ז)') → ['מספר','יצרן','מז']
  test('no match → stacked margin', …) // two requests that match nothing on page 2 → {x:.97,y:.05,found:false} and {x:.97,y:.12,found:false}
  test('OCR page (no lines) → margin', …) // linesOf returns undefined
  test('second segment used when first fails', …)
  ```
- [ ] **Step 2:** Run `npx playwright test --project=selftest gui/doc/anchors.selftest.spec.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: place AI and automatic comments on the page`.

---

### Task 5: Doc API

**Files:**
- Create: `gui/doc/doc-info.ts`, `gui/api/doc.ts`, `gui/doc/doc-api.selftest.spec.ts`
- Modify: `gui/events.ts` (`GuiEvent`), `gui/server.ts` (register)

**Interfaces:**
- Consumes: Tasks 2–4; `loadManifest`/`SUBMISSION_ID` (`grader/manifest.ts`); `loadReview` (`grader/ai/review.ts`); `loadExtract` (`grader/ai/extract.ts`); `loadAutomaticResults` (`gui/rebuild.ts`); `exercises` (`exercises/registry.ts`).
- Produces:
  - `GuiEvent` changed: `what` gains `'marks'`, plus optional `id?: string`.
  - `docInfo(ex: string, id: string): Promise<DocInfo>`. `pdf` is false and `pages` is `[]` when the work folder has no `main.pdf`. Layer is `'tablet'` when `tabletCopyFile` exists. `pages` is `pdfPages(main.pdf)`, and `tabletPages` is `pdfPages(tablet copy)` when there is one. Anchors (always computed against the **main** layer's words) cover:
    - every suggestion in `review.json`, as `{ no: comment.no, segments: evidenceSegments(evidence, page) }`;
    - every flag of the submission's automatic result (results.json, `r.id === id`) whose comment has a section, as `{ no, segments: sectionPages.map(p => ({ page: p, text: flag.detail ?? flag.text })) }`. Section pages come from `extract.json`: `erd→erd`, `nf→tables`, `constraints→constraints`, `ddl→ddl`, and page 1 when not found.
  - `basePdf(ex, id): { file: string; layer: Layer } | undefined`, the tablet copy or `main.pdf`.
  - Routes in `registerDocApi(router: Router, hub: EventHub)`:
    - `GET /api/exercises/:ex/submissions/:id/doc` → `DocInfo`
    - `GET /api/exercises/:ex/submissions/:id/pages/:layer/:file` → `:file` must match `/^(\d+)\.png$/`, `:layer` ∈ Layer, else 404. Serves `renderPage(...)` via `serveFile`.
    - `PUT /api/exercises/:ex/submissions/:id/marks/:markId` (body: a `Mark` whose `id === markId`, validated by `markProblem` → 400) → `{ marks }`, then broadcasts `{type:'changed', what:'marks', exercise, id}`.
    - `DELETE /api/exercises/:ex/submissions/:id/marks/:markId` → `{ marks }`, then broadcasts the same event.
  - Unknown submission → 404 `'אין הגשה כזו'`. Page out of range → 404 `'אין עמוד כזה'`.

- [ ] **Step 1: Write the failing tests** (`makeDataRoot` + `startTestServer`; replace `main.pdf` with a 2-page `textPdf`; give the fixture's suggestions `evidence: 'עמ\' 1: "CREATE TABLE Trip"'`):
  ```ts
  test('doc info: pages, layer, anchors', …) // 2 pages, layer 'main', anchors[C.ERD_MISSING_ENTITY.no].found === true on page 1; anchors for DDL_ERRORS present
  test('a page image is a PNG; page 3 and "x.png" are 404', …)
  test('PUT then GET returns the mark; DELETE removes it', …)
  test('a bad mark is 400 and nothing is written', …)
  test('PUT without X-Grader is refused', …)       // 403/400 as checkRequest answers
  test('a mark save broadcasts a marks event', …)  // read /api/events (SSE) until {"what":"marks","id":"123456"}
  test('marks survive a wiped .work render cache', …) // PUT mark, rm -r .work/ex1/123456/render, GET doc → mark still there, page PNG renders again
  test('no main.pdf → pdf:false, pages []', …)
  ```
- [ ] **Step 2:** Run `npx playwright test --project=selftest gui/doc/doc-api.selftest.spec.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement and register in `startServer` next to `registerSubmissionsApi`.
- [ ] **Step 4:** Run the tests plus `gui/server.selftest.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: document API (pages, anchors, marks)`.

---

### Task 6: Document view – pages, AI pins, navigation

**Files:**
- Create: `gui/client/doc/view.ts`, `gui/client/doc/pages.ts`, `gui/doc-view.selftest.spec.ts`
- Modify: `gui/client/grades/page.ts` (view mode), `gui/client/grades/group-body.ts` (`openDoc` dep + button), `gui/client/main.ts` (route), `gui/client/pages/exercise.ts` (pass `view`), `gui/public/app.css`

**Interfaces:**
- Consumes: `groupBody`, `GroupBodyDeps` (Task 1); `DocInfo`, `Anchor`, `inkSvg`, `boxSvg` (Task 2); the API (Task 5).
- Produces:
  ```ts
  // gui/client/doc/view.ts
  export interface DocViewDeps extends GroupBodyDeps {
    exercise: string;
    /** Names in the list's current filter/sort order (page.ts visibleGroups). */
    order(): string[];
    /** Saves grade edits now (GradesSync.flush). */
    flush(): Promise<void>;
    close(): void;              // back to the list
  }
  export interface DocView {
    element: HTMLElement;
    show(name: string): void;   // loads that group's submission (GET …/doc), replaceState to #/ex/<ex>/grades/<name>/doc
    redraw(): void;             // after a model change: the panel and the pins
    onMarksChanged(id: string): void;
    dispose(): void;
  }
  export function createDocView(deps: DocViewDeps): DocView;

  // gui/client/doc/pages.ts
  export interface PinView { no: number; page: number; x: number; y: number; state: 'pending' | 'flag' | 'faded'; markId?: string }
  export interface PagesView {
    element: HTMLElement;                       // the scroll container
    setDoc(exercise: string, id: string, info: DocInfo, layer: Layer): void;
    setPins(pins: PinView[]): void;
    setMarks(marks: Mark[]): void;
    setZoom(z: number): void;                   // 1 = fit width; 0.5..3
    pageAt(clientX: number, clientY: number): { page: number; x: number; y: number } | undefined;
    onPinTap?: (pin: PinView, at: DOMRect) => void;
  }
  export function createPagesView(): PagesView;
  /** Which pins to show: stored pins + anchors for current flags and pending suggestions that have no stored pin; rejected → none. */
  export function pinsFor(g: GroupView, info: DocInfo, marks: Mark[]): PinView[];
  ```
- Route: add `{ pattern: '/ex/:ex/:tab/:group/:view', section: 'semester', page: exercisePage }`. `exercisePage` passes `view` to `TabPage(panel, ex, group?, view?)`, and `renderGradesTab(root, exercise, openGroup?, view?)` opens the document view when `view === 'doc'`.
- page.ts changes: `ui.view: 'list' | 'doc'`. A "בדיקה על הקובץ" button goes in each group's actions (in `group-body.ts`, via a new optional `openDoc?(name)` dep) and a toggle in the header. Doc mode hides `stats/tools/meta/list` and shows `doc.element`. `schedule()`'s flush calls `doc.redraw()` in doc mode. `checkAndNext` calls `doc.show(next)` in doc mode. `onChanged('marks')` passes the event's `id` to `doc.onMarksChanged`. While in doc mode, `main` gets class `wide` (CSS `.wrap.wide{max-width:none}`).
- Layout (CSS): a toolbar at the top, then a grid `minmax(0,1fr) 380px`. Under `@media (max-aspect-ratio: 1/1)` the panel becomes a fixed bottom drawer (55vh) toggled by a "הערות" button. Toolbar buttons are at least 44px tall. Each page is a `div.doc-page` with `aspect-ratio: W/H`, an `<img loading="lazy">`, an `<svg viewBox="0 0 W H">` and absolutely positioned pin buttons (`left/top` in %).
- Pin look: a circle with the number. Pending = dashed border plus an "AI" tag. Faded = 40% opacity.
- Tapping a pin opens a card with: the text, points, and for pending pins the detail, evidence and reason with אישור/דחייה (`ops.acceptSuggestion` / `rejectSuggestion` → `deps.after(changed, name)`), plus a close button.

- [ ] **Step 1: Write the failing UI tests** (pattern of `gui/ui.selftest.spec.ts`; the data root has a 2-page text PDF, and the fixture's suggestions are on page 1 with a quote that matches):
  ```ts
  test('open from the group, pages and pins show', …) // click [data-k=open-doc] → URL ends /123456/doc; 2 .doc-page img loaded (naturalWidth>0); 2 .pin.pending
  test('accept a pending AI pin from its card', …)    // tap pin → card → אישור → grade-edits.json groups['123456'].suggestions[no]==='accepted'; pin no longer .pending
  test('reject hides the pin', …)
  test('prev/next follow the list filter; filter survives', …) // two groups, filter 'ai' → next skips OTHER; back to list → chip 'ai' still pressed
  test('deep link opens the document view', …)        // goto #/ex/ex1/grades/123456/doc
  test('a group without main.pdf', …)                 // rm main.pdf → text 'אין קובץ PDF להגשה זו', panel still there
  test('check & next moves to the next group in doc mode', …)
  ```
- [ ] **Step 2:** Run `npx playwright test --project=selftest gui/doc-view.selftest.spec.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement (route, page.ts mode, `view.ts`, `pages.ts`, `pinsFor`, CSS).
- [ ] **Step 4:** Run this file plus `gui/ui.selftest.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: document view of the grades tab with AI pins`.

---

### Task 7: Marking tools – pin, box, pen, eraser, undo

**Files:**
- Create: `gui/client/doc/tools.ts`, `gui/client/doc/marks-store.ts`, `gui/client/doc/picker.ts`
- Modify: `gui/client/doc/view.ts` (toolbar + wiring), `gui/client/doc/pages.ts` (live stroke layer), `gui/public/app.css`, `gui/doc-view.selftest.spec.ts`

**Interfaces:**
- Consumes: `searchComments` (Task 1); `Mark`, `MARK_ID`, `INK_COLORS` (Task 2); `PagesView.pageAt`, `setMarks` (Task 6); the routes (Task 5).
- Produces:
  ```ts
  // marks-store.ts
  export class MarksStore {
    constructor(exercise: string, id: string, onChange: (marks: Mark[]) => void);
    marks: Mark[];
    reset(marks: Mark[]): void;
    /** Saves (PUT); `undoAlso` runs when this add is undone (e.g. remove the flag the gesture added). */
    add(mark: Mark, undoAlso?: () => void): Promise<void>;
    update(mark: Mark): Promise<void>;              // PUT; undo restores the old mark
    remove(markId: string): Promise<void>;          // DELETE; undo puts it back
    undo(): Promise<boolean>;
    canUndo(): boolean;
    /** Reloads from the server unless a save is on its way (then after it). */
    reload(): Promise<void>;
  }
  export function newMarkId(): string;               // 16 hex chars from crypto.getRandomValues
  // tools.ts
  export type Tool = 'pin' | 'box' | 'pen' | 'eraser';
  export function attachTools(pages: PagesView, opts: {
    tool(): Tool; color(): string;
    onPinAt(at: { page: number; x: number; y: number }, screen: DOMRect): void;
    onBox(box: Omit<BoxMark, 'id' | 'kind' | 'no'>, screen: DOMRect): void;
    onInk(ink: Omit<InkMark, 'id' | 'kind'>): void;
    onErase(markId: string): void;
    onPinMove(pin: PinView, to: { page: number; x: number; y: number }): void;
  }): () => void;                                    // returns detach
  // picker.ts
  export function openPicker(at: DOMRect, opts: {
    g: GroupView; comments: Comment[]; allowNone: boolean;
    onPick(no: number | undefined): void;           // undefined = "ללא הערה" (boxes only)
  }): void;
  ```
- Behaviour (decided):
  - **Pen draws, finger scrolls.** With pen/box/eraser active, the overlay has `touch-action: none`. Touch pointers scroll the page container by their delta. Only `pointerType === 'pen'` or `'mouse'` draws. A pen with `buttons & 2` (S Pen side button) erases.
  - **Ink:** collect `getCoalescedEvents()` points (x, y normalised to the page, `pressure || 0.5`). On pointerup drop points less than 0.002 from the previous one, round to 4 decimals and `store.add`. Width is 0.003 of the page width.
  - **Pin tool:** a tap (moved less than 10px) opens the picker. It lists, in order: the group's flags without a stored pin, then pending suggestions, then `searchComments(comments, query, exclude)`. The pick sets the pin. If the comment is neither a current flag nor a pending suggestion, it also calls `ops.add(name, no)` and passes `undoAlso = () => { if the flag is still there with no hand points/detail: ops.remove(name, no) }`. Picking a pending suggestion **never** accepts it.
  - **Box tool:** drag a rectangle, then the picker with `allowNone`. Same flag rule as pins.
  - **Eraser:** removes an ink mark within 12px of the pointer (segment distance) or a box containing it. Pins are deleted from their card ("מחיקת המיקום"), which removes the location only.
  - **Drag a pin** (pin tool, more than 10px): a stored pin → `update`. A computed anchor → `add` a new pin with that `no`. Grade edits are never touched.
  - **Remote marks change:** `onMarksChanged(id)` → `store.reload()`, deferred while a stroke is in progress (applied on pointerup).
  - **Errors:** a failed save reverts the local change and shows a toast `'שמירת הסימון נכשלה'`.
  - **Toolbar:** tool buttons (aria-pressed), three colour swatches (`INK_COLORS`), "ביטול סימון" (`store.undo`, disabled when `!canUndo()`), zoom −/fit/+.

- [ ] **Step 1: Write the failing UI tests** (in `gui/doc-view.selftest.spec.ts`; pen input is dispatched as `PointerEvent`s with `pointerType:'pen'` through `page.evaluate`):
  ```ts
  test('pin from the table adds the comment and the location', …) // pin tool, tap page 1, pick C.MISSING_FK → flag row in panel; marks file has pin {no}; grade-edits has flags[no]
  test('undo mark removes the pin and the flag it added', …)
  test('picking a pending suggestion only places it', …)          // suggestions[no] stays undefined in grade-edits; pin still .pending
  test('dragging an AI pin stores a location, does not accept', …)
  test('pen stroke is saved, undo removes it', …)                  // marks file: 1 ink, points.length % 3 === 0; after undo: 0
  test('touch does not draw with the pen tool', …)                 // pointerType 'touch' moves → no ink; container scrollTop changed
  test('eraser removes the stroke under it', …)
  test('box with "ללא הערה" saves a box without no', …)
  test('a pin whose flag was removed is faded', …)                  // remove flag in panel → pin has class faded; marks file still has the pin
  test("another device's mark appears; a stroke in progress survives", …) // PUT a mark via API during pointerdown..pointermove → after pointerup both the new ink and the remote mark are in the marks file and on screen
  ```
- [ ] **Step 2:** Run `npx playwright test --project=selftest gui/doc-view.selftest.spec.ts`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the file. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: pins, boxes, S Pen ink and eraser on the document view`.

---

### Task 8: Export the annotated PDF

**Files:**
- Create: `gui/doc/export.ts`, `gui/doc/export.selftest.spec.ts`
- Modify: `gui/api/doc.ts` (route), `gui/client/doc/view.ts` (button)

**Interfaces:**
- Consumes: `docInfo`, `basePdf` (Task 5); `renderPage` (Task 3); `inkSvg`, `boxSvg` (Task 2); `applyEdits` (`grader/apply-edits.ts`); `loadEdits` (`grader/edits.ts`); `feedbackText` (`grader/grade.ts`); `exercises`; `chromium` from `@playwright/test`.
- Produces:
  ```ts
  export interface ExportInput { title: string; result: StudentResult /* edits applied */; info: DocInfo; images: string[] /* page PNG paths, in order */ }
  /** Pure: the HTML Chromium prints. Pins: the current flags only (stored pins, else their anchor); boxes without `no` or with a current flag's `no`; all ink; last page = feedbackText in <pre dir=rtl>. Every text HTML-escaped. */
  export function exportHtml(input: ExportInput): string;
  /** Writes results/<ex>/annotated/<group>.pdf and returns its path. */
  export function exportAnnotated(ex: string, id: string): Promise<string>;
  ```
- Route: `POST /api/exercises/:ex/submissions/:id/annotated` → `{ file: 'annotated/<group>.pdf' }`, refused with `EXERCISE_BUSY` while `lockedBy(ex)`. The client awaits `deps.flush()` and pending mark saves, POSTs, then downloads `/files/results/<ex>/annotated/<group>.pdf` (the existing route) through a temporary `<a download>`.
- Each page in the HTML is a `<section>` sized `W pt × H pt` (CSS `@page { margin: 0 }` plus `break-after: page`; `page.pdf({ preferCSSPageSize: true })`). The page image fills the section, with an SVG overlay. A pin is a number badge with a callout holding `(no) text` (max-width 35% of the page, placed toward the page's centre). Write the HTML into `renderDir(ex,id)/export.html` next to the PNGs and `page.goto(pathToFileURL(...))`.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  test('exportHtml: accepted and automatic comments, not pending or rejected', …) // result with flag DDL_ERRORS + accepted ERD_ISA; suggestion ERD_MISSING_ENTITY pending → html contains C.DDL_ERRORS.text and C.ERD_ISA.text, not C.ERD_MISSING_ENTITY.text
  test('exportHtml: a stored pin of a removed comment is left out', …)
  test('exportHtml escapes text', …)  // detail '<b>x</b>' → '&lt;b&gt;x' present, '<b>x' absent
  test('exportAnnotated: pages + 1', …) // data root with a 2-page textPdf → pdfinfo Pages: 3; file under results/ex1/annotated/123456.pdf
  test('export uses the tablet copy when there is one', …) // write a 1-page textPdf as tabletCopyFile → Pages: 2
  ```
- [ ] **Step 2:** Run `npx playwright test --project=selftest gui/doc/export.selftest.spec.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the module, the route and the "ייצוא PDF מוער" toolbar button (busy state via `setBusy`).
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: export an annotated PDF for the student`.

---

### Task 9: Tablet round trip (needs Task 0's results)

**Files:**
- Create: `gui/tablet.ts`, `gui/api/tablet.ts`, `gui/fake-adb.ts`, `gui/tablet.selftest.spec.ts`
- Modify: `gui/server.ts` (register), `gui/client/doc/view.ts` (buttons, layer toggle), `CLAUDE.md` (prerequisite `adb`, one line on USB / wireless pairing)

**Interfaces:**
- Consumes: `tabletCopyFile`, `setTablet` (Task 2); `pdfPages` (Task 3); `SUBMISSION_ID`.
- Produces:
  ```ts
  // gui/tablet.ts. Every constant below is set from the spec's "Spike results (tablet)".
  export const NOTES_PACKAGE = 'com.samsung.android.app.notes';
  export const PUSH_DIR = '/sdcard/Documents/Grading';
  export const SAVED_DIRS: string[];            // where Samsung Notes saves (spike Step 3); includes PUSH_DIR
  export const OPEN_URI: 'file' | 'content';    // spike Step 2
  export interface DeviceState { adb: boolean; state: 'none' | 'one' | 'unauthorized' | 'several'; model?: string }
  export function deviceState(): Promise<DeviceState>;
  export function remoteName(ex: string, id: string): string;  // `${ex}-${id}`; throws unless ex /^[a-z0-9]+$/ and SUBMISSION_ID
  export function pushAndOpen(ex: string, id: string, pdf: string): Promise<{ opened: boolean; path: string }>;
  /** Newest file in SAVED_DIRS whose name contains remoteName and whose mtime > since; undefined when none. */
  export function findSaved(ex: string, id: string, since: Date): Promise<string | undefined>;
  export function pull(remote: string, local: string): Promise<void>;
  ```
  - The adb binary is `process.env.GRADER_ADB_BIN ?? 'adb'`, run with `execFile` (`GRADER_ADB_BIN` may be a `.ts` file: then run `process.execPath` with `[require.resolve('tsx/cli'), file, ...args]`, as the fake-claude setup does). `ENOENT` → `{ adb: false }`.
  - `findSaved` lists with `adb shell ls -l --time-style=+%s <dir>` per dir (or `stat -c '%Y %n'` if the spike shows `ls` lacks it) and parses the result.
- Routes:
  - `GET /api/tablet` → `DeviceState`
  - `POST /api/exercises/:ex/submissions/:id/tablet/push` → pushes the clean `main.pdf`, `setTablet({ pushedAt: now })`, returns `{ opened, path }`. When not opened, the client toast says `'הקובץ נשלח ל-<path> – פתחו אותו מ"הקבצים שלי" ב-Samsung Notes'`.
  - `POST …/tablet/pull` → `findSaved(…, pushedAt)`. If there's none, 404 `'לא נמצא בטאבלט קובץ שנשמר אחרי השליחה'`. Otherwise pull it to a temp file in `annotationsDir`, check it with `pdfPages` (400 `'הקובץ מהטאבלט אינו PDF תקין'` if that fails), rename it to `tabletCopyFile`, `setTablet({ …, pulledAt, sha256 })`, broadcast `marks`.
  - `DELETE …/tablet` → removes the tablet copy, clears `pulledAt`/`sha256`, broadcasts.
  - Device problems are 409 with Hebrew messages: `'לא מחובר טאבלט (adb devices ריק)'`, `'יש לאשר את החיבור בטאבלט'`, `'מחוברים כמה מכשירים – נתקו את המיותרים'`, and `'adb אינו מותקן'` (503).
- Client: the toolbar shows "שליחה לטאבלט", "משיכה מהטאבלט", a layer toggle ("מקור" / "מהטאבלט") when `info.tablet?.pulledAt`, and "מחיקת עותק הטאבלט". The device state goes in a `title`/label.
- `gui/fake-adb.ts` reads `FAKE_ADB_DIR` (a temp folder standing in for `/sdcard`). It implements `devices`, `push`, `pull`, `shell ls -l --time-style=+%s` and `shell am start` (appends the argv to `FAKE_ADB_DIR/am.log`), and `FAKE_ADB_STATE` = `none|one|unauthorized|several`.

- [ ] **Step 1:** Set the constants from the spec's spike results.
- [ ] **Step 2: Write the failing tests** (test server with `GRADER_ADB_BIN=gui/fake-adb.ts`):
  ```ts
  test('device states map to messages', …)             // each FAKE_ADB_STATE → GET /api/tablet state; push → 409 message (none/unauthorized/several)
  test('adb missing → 503', …)                         // GRADER_ADB_BIN=/nonexistent
  test('push copies the clean PDF and opens Notes', …) // file in FAKE_ADB_DIR/Documents/Grading/ex1-123456.pdf equals main.pdf; am.log has -p com.samsung.android.app.notes; marks file has tablet.pushedAt
  test('pull takes the newest saved copy after the push', …) // two candidate files (older than push / newer) → tabletCopyFile equals the newer; doc info layer 'tablet'
  test('pull refuses a non-PDF', …)
  test('delete tablet copy → layer main', …)
  test('remoteName refuses unsafe ids', …)             // remoteName('ex1', '1; rm') throws
  ```
- [ ] **Step 3:** Run `npx playwright test --project=selftest gui/tablet.selftest.spec.ts`. Expected: FAIL.
- [ ] **Step 4:** Implement the module, the routes, the fake and the client buttons.
- [ ] **Step 5:** Run the tests. Expected: PASS.
- [ ] **Step 6:** Commit: `feat: send a submission to Samsung Notes and pull it back over adb`.

---

### Task 10: Whole-feature check

- [ ] **Step 1:** `npx tsc --noEmit && npm run selftest`. Expected: no type errors, all selftests pass. The DDL selftests need the SQL Server container: run `npm run db:up` first, or note them as skipped.
- [ ] **Step 2:** Manual check on the tablet over `npm run gui -- --lan`. Open group 304950 in the document view and confirm:
  - the AI pins land on pages 2, 4 and 7;
  - accepting one changes the grade;
  - the S Pen draws while a finger scrolls;
  - "ביטול סימון" undoes;
  - the export opens with the pins, the ink and the feedback page;
  - push, write in Samsung Notes, save, then pull shows the handwriting under the pins;
  - re-exporting includes the handwriting.
