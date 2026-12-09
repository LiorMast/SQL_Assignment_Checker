# Document view: touch zoom, full screen, comment bank — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Pinch zoom and finger panning with sharp pages, a full-screen document view, and a comment bank in the side
panel.

**Architecture:** The app handles finger gestures in `gui/client/doc/tools.ts`. Zoom is applied as the sheet's width
(`pages.zoomAt`), and the page images switch to `@2x` (400 dpi) past 200%. Full screen uses the Fullscreen API on the
view section. The bank is a persistent element in the side panel, and its editor is the existing comments dialog.

**Tech Stack:** TypeScript, plain DOM, esbuild, Playwright self-tests, poppler.

**Spec:** `docs/superpowers/specs/2026-12-09-doc-zoom-fullscreen-design.md`

## Global Constraints

- No new npm dependencies.
- Text the grader sees is in Hebrew; code comments are in English.
- The PC GUI is unchanged apart from the new controls. The mouse wheel and scrollbars still work.
- The pen's palm rejection stays: fingers do nothing while a stroke, box or erase is in progress.
- Run with `npx playwright test --project=selftest <file>`. Typecheck with `npx tsc --noEmit`.

## Review Focus

- **A pinch that starts while one finger is already scrolling.** It must turn into a pinch without a jump.
- **Fling after a release.** A new touch, a tool change or a group change must stop it.
- **Images switching to `@2x` while zooming.** There must be no request storm, only after a 300 ms settle.
- **Full screen.** The picker, the toasts and the pool dialog must be visible; leaving the view exits full screen.
- **The bank's search box.** It must survive redraws triggered by model changes.

---

### Task 1: Sharper page images (server)

**Files:** `gui/doc/render.ts`, `gui/api/doc.ts`, `gui/doc/render.selftest.spec.ts`, `gui/doc/doc-api.selftest.spec.ts`

**Produces:**
- `renderPage(pdf, dir, layer, page, scale: 1 | 2 = 1): Promise<string>`;
- the route `…/pages/:layer/<N>@2x.png`.

- [ ] Test: in `render.selftest`, "a page at scale 2 has twice the pixel width". Compare the PNG IHDR width of scale 2
      with that of scale 1.
- [ ] Test: in `doc-api.selftest`, `GET …/pages/main/1@2x.png` returns 200 image/png, and `1@3x.png` returns 404.
- [ ] Implement: the cache name suffix is `@2x`, rendered at `RENDER_DPI * scale`, and the route regex is
      `^(\d{1,4})(@2x)?\.png$`.
- [ ] Commit.

### Task 2: Touch pan, fling and pinch zoom (client)

**Files:** `gui/client/doc/tools.ts`, `pages.ts`, `view.ts`, `gui/public/app.css`, `gui/doc-view.selftest.spec.ts`

**Produces:**
- `PagesView.zoomAt(z: number, clientX: number, clientY: number): void`, which replaces `setZoom`;
- `ToolOptions.zoom(): number` and `ToolOptions.onZoom(z: number, clientX: number, clientY: number): void`.

- [ ] Tests, with touch pointer events dispatched on the page:
  - a one-finger drag scrolls `.doc-pages` in the pin tool and in the pen tool;
  - a finger tap in the pin tool opens the picker;
  - a two-finger spread doubles the zoom label (about 200%);
  - after the zoom passes 200% and settles, the `img` srcs end in `@2x.png`;
  - after a pinch to 180%, + gives 200%.
- [ ] Implement:
  - `touch-action: none` on `.doc-sheet` for all tools;
  - fingers in the pin tool start a `tap` that becomes a `scroll` once moved more than `TAP`;
  - a second touch turns the touch gestures into a `pinch` with the start distance, the start zoom and the last
    midpoint;
  - fling: on release, take the velocity of the last 100 ms and run a rAF decay (×0.95 per frame) until it drops below
    0.02 px/ms. Any pointerdown, or `detach`, stops it;
  - zoom is clamped to 0.5..6;
  - in the view, `ZOOMS` gets the new steps, and the +/− buttons pick the next step;
  - pages: the hi-res switch is debounced 300 ms in `zoomAt`, and `setDoc` applies the current scale.
- [ ] Commit.

### Task 3: Full screen and the collapsible side panel

**Files:** `view.ts`, `picker.ts`, `gui/client/dom.ts` (toast), `app.css`, `gui/client/grades/page.ts` (exit on close),
`gui/doc-view.selftest.spec.ts`

- [ ] Tests:
  - the full-screen button calls `requestFullscreen` on `.doc-view`, checked through a stub on
    `Element.prototype.requestFullscreen`;
  - "הערות" collapses the side panel on a wide screen, and it stays collapsed after a reload;
  - the picker opens inside the full-screen element when there is one.
- [ ] Implement:
  - the button `data-k=doc-fullscreen` and the `fullscreenchange` handler;
  - `overlayRoot()` = `document.fullscreenElement ?? document.body`, exported from `dom.ts` and used by the picker and
    the toast;
  - the `side-collapsed` class, with its state in localStorage;
  - CSS for `.doc-view:fullscreen` and the collapsed strip;
  - leaving the view exits full screen.
- [ ] Commit.

### Task 4: The comment bank

**Files:** `gui/client/doc/bank.ts` (new), `view.ts`, `app.css`, `gui/doc-view.selftest.spec.ts`

**Produces:** `createBank(opts: { model; pool; add(no: number): void; dropAt(no: number, clientX: number, clientY: number): void }): { element: HTMLElement; render(g: GroupView | undefined): void }`.

- [ ] Tests:
  - the bank lists the table in three groups, and the group's comment shows "בקבוצה";
  - + adds the comment (it shows in the panel and the + disappears);
  - dragging the grip onto a page adds a pin and the flag;
  - ✎ opens the pool dialog on that comment;
  - the search box keeps its text and focus across a model change.
- [ ] Implement as in the spec. The side panel becomes `aside > [groupHost, bank.element]`, and redraw swaps only
      `groupHost`. `dropAt` uses `pages.pageAt` and adds the pin as `onPinAt` does, without the picker.
- [ ] Commit.

### Task 5: Docs and a check on the tablet

- [ ] CLAUDE.md, in the GUI section: one line on pinch zoom, full screen and the bank.
- [ ] Run the full self-test suite and `npx tsc --noEmit`.
- [ ] On the tablet over adb: pinch, fling, full screen, the bank and the dialog.
- [ ] Commit.
