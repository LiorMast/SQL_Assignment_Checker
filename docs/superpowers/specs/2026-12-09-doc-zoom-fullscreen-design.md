# Document view: touch zoom, full screen and a comment bank

## Intent

The grader marks submissions on a Galaxy Tab S6 Lite in the grades tab's document view. They want three things:
- to read small text, such as ERD labels, by pinching to zoom and moving the pages with a finger;
- a full-screen mode that keeps only the toolbar on top, the pages and a collapsible side panel;
- in that side panel, the whole comments table (a "comment bank") under the group's own comments, editable through a
  modal window without leaving full screen.

The grader approved this design in the conversation on 2026-12-09.

## Approaches

There was one sensible way to build each part:
- **Zoom.** The app catches the gestures itself, and the server renders sharper page images.
  - pdf.js was rejected earlier: it is a new dependency and would run untrusted PDFs in the page.
  - The browser's native pinch was rejected: it zooms the whole app, toolbar included.
- **Full screen.** The browser's Fullscreen API on the document view.
- **Comment bank.** The full table goes in the existing side panel, under the group's panel. A second panel was
  rejected. The editor is the grades tab's existing comments-table dialog (`gui/client/grades/pool.ts`), not a new one.

## Design

### Touch: `gui/client/doc/tools.ts`, `pages.ts`, `view.ts`

- **The app handles every finger in every tool.**
  - `.doc-sheet` gets `touch-action: none` for every tool. Today only pen, box and eraser have it.
  - **One finger** drags the pages in any direction. On release it keeps gliding with the release speed and slows down
    (friction), the way the browser's own scrolling feels.
  - **Pin tool:** a finger that moves less than the tap distance is still a tap and places a pin. A mouse in the pin
    tool behaves as today.
- **Two fingers pinch-zoom** between 50% and 600%.
  - The page point under the fingers' midpoint stays under it.
  - Moving the midpoint pans.
  - A third finger is ignored.
  - While the pen, box or eraser is drawing, fingers do nothing, as today (palm rejection).
- **How a zoom is applied.** `pages.zoomAt(z, clientX, clientY)` sets the sheet's width (as today) and moves the
  scroll position so that point stays put. The view keeps the zoom value and the label.
- **The buttons.**
  - The −/+ steps become 50, 75, 100, 125, 150, 200, 250, 300, 400, 500 and 600%.
  - After a pinch, − and + go to the next step below or above the current zoom.
  - The label button (fit width) still returns to 100%.
- The mouse wheel and the scrollbars on the PC are unchanged.

### Sharp pages: `gui/doc/render.ts`, `gui/api/doc.ts`, `pages.ts`

- **Server.** `renderPage(pdf, dir, layer, page, scale = 1 | 2)`.
  - Scale 2 renders at 400 dpi and is cached as `…-p<N>@2x.png`.
  - The page route accepts `<N>.png` and `<N>@2x.png`.
- **Client.** When the zoom passes 200%, each page's image switches to `@2x`; at 200% or less it goes back to the
  normal image.
  - The switch happens 300 ms after the zoom stops changing.
  - Lazy loading keeps pages off screen from loading.
- The export and the anchors are unchanged.

### Full screen: `view.ts`, `gui/public/app.css`

- **The button.** A toolbar button "מסך מלא" (`data-k=doc-fullscreen`) calls `requestFullscreen()` on the document view
  section.
  - Pressed again, or Esc, or the back gesture, leaves full screen.
  - The button shows `aria-pressed` while in full screen.
  - It is hidden when `document.fullscreenEnabled` is false.
- **Layout.** In full screen, the section fills the screen: the toolbar on top, and the pages and the side panel
  below.
- **What must stay visible in full screen** (only the full-screen element and the top layer are drawn):
  - The picker (`picker.ts`) and the toast (`dom.ts`) attach to `document.fullscreenElement ?? document.body`.
  - The pin card already attaches to the view.
  - The comments dialog is a modal `<dialog>`, which is in the top layer and shows over full screen.
- Leaving the document view (back to the list) exits full screen.

### Side panel and comment bank: `gui/client/doc/bank.ts` (new), `view.ts`

- **What the side panel holds.** The group's panel (`groupBody`, redrawn on each change as today) and, under it, the
  bank. The bank is built once and kept across redraws, so its search box keeps its focus and text.
- **The bank** (`createBank`):
  - a heading "טבלת ההערות", a search box (`searchComments`, the same matching as the adder) and a button
    "עריכת הטבלה" that opens the comments dialog (`pool.open()`);
  - the rows of `model.view.comments`, with hand edits and hand-added comments, in three groups:
    - הערות התרגיל (1–100);
    - הערות נוהל (101–200);
    - הערות שנוספו ידנית (201+).
- **Each row** shows the number, the text and the points (`pointsLabel`), and:
  - a mark "בקבוצה" when the group has the comment, or "הצעת AI" when it is a pending suggestion;
  - **+**: adds the comment to the group (`ops.add`), hidden when the group has it;
  - **✎**: opens the dialog on that comment (`pool.editComment(no)`);
  - **a grip (⠿)** with `touch-action: none`: dragging it shows a floating copy of the row. Dropping it on a page puts
    a pin there and adds the comment if the group lacks it. This is the same path as placing a pin with the pin tool:
    `store.add(pin, ensureFlag(no))`, which is one undo step. The rest of the row scrolls the list normally.
- **Collapsing.** The toolbar's "הערות" button now shows on wide screens too.
  - It collapses the side panel to a 44 px strip whose only content is a button to open it again.
  - The choice is kept in `localStorage` (`doc-side-collapsed`).
  - On narrow screens it still opens the bottom sheet, as today.
- **The dialog's "groups with this comment".** It closes the dialog and shows the grades list, which also exits full
  screen. That follows from the rule above.

## Non-goals

- Pinch on the grades list.
- Rendering above 400 dpi.
- Ctrl+wheel zoom on the PC.
- Editing the table anywhere but the existing dialog.
- Section titles inside the exercise comments.

## Tests

- **Self-tests in `gui/doc-view.selftest.spec.ts`**, with synthetic touch pointer events, as the pen tests do:
  - a one-finger touch drag scrolls in the pin tool and in the pen tool;
  - a finger tap with the pin tool still opens the picker;
  - a two-finger pinch raises the zoom, and the label shows it;
  - above 200% the images ask for `@2x`;
  - − and + after a pinch go to the next step;
  - the full-screen button calls `requestFullscreen` on the view;
  - the bank's + adds the comment;
  - dragging a bank row onto a page adds a pin and the flag;
  - ✎ opens the dialog on that comment;
  - the collapse button collapses, and the state survives a reload.
- **`gui/doc/render.selftest.spec.ts`:** a scale-2 page has twice the pixel width.
- **The API:** `@2x` is served, and a bad file name is a 404.
- **Manual, on the tablet over adb:**
  - pinch and fling feel right;
  - the ERD labels are readable at 300–400%;
  - full screen with the bank, the dialog and a toast.
