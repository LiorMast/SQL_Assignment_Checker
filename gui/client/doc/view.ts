// The grades tab's document view (its main view): one group at a time, its submission's pages with the comments
// pinned where they apply, and a side panel with two panes: the group's comments (the same as an open row of the list,
// and the comment bank) or the groups (to open another one). Prev/next and the groups pane follow the list's filter
// and sort. It shares the grades tab's model, saving and undo; the address follows with replaceState (not the router,
// which would rebuild the tab).
import { DEFAULT_DOC_SETTINGS, INK_COLORS, WRITTEN_SIZE, WRITTEN_SIZES, type DeviceState, type DocInfo, type DocSettings, type FactCheck, type Layer, type Mark, type PinMark } from '../../shared/doc';
import { api, ApiError } from '../api';
import { isApp } from '../app-mode';
import { el, fmt, icon, num, setBusy, swap, toast } from '../dom';
import { followEnabled, followWaiting, setFollow, typingIn, type Followed } from '../focus';
import { gradeStepper, groupBody, type GroupBodyDeps } from '../grades/group-body';
import { checkButton } from '../grades/group-tags';
import { hasItems, itemActions } from '../grades/suggestions';
import type { GroupFilter } from '../grades/group-filter';
import type { GroupView } from '../grades/model';
import { MarksStore, newMarkId } from './marks-store';
import { createPagesView, pinsFor, type PinView } from './pages';
import { createBank } from './bank';
import { createFactsPanel } from './facts-panel';
import { createGroupsPanel } from './groups-panel';
import { closePicker, openPicker } from './picker';
import { attachTools, type Tool } from './tools';

export interface DocViewDeps extends GroupBodyDeps {
  exercise: string;
  /** The grades tab's search, filter and sort (shared with the list). */
  filter: GroupFilter;
  /** Saves the grade edits now. */
  flush(): Promise<void>;
  /** Back to the list. */
  close(): void;
  /** A group was shown (the PC announces it for the tablet app). */
  shown(name: string): void;
}

export interface DocView {
  element: HTMLElement;
  /** Shows that group (loads its submission's pages) and puts it in the address. */
  show(name: string): void;
  /**
   * Shows that group for the tablet app following the PC (closing a pin's card or the picker), unless a gesture is in
   * progress or a field of the panel is being typed in: then 'later' (gui/client/focus.ts offers it again).
   */
  follow(name: string): Exclude<Followed, false>;
  /** After a change of the model: the panel and the pins. */
  redraw(): void;
  /** A submission's marks changed (another device, or the tablet). */
  onMarksChanged(id: string): void;
  /** The exercise's document settings changed (another device). */
  onSettingsChanged(): void;
  /** The group shown, if any. */
  current(): string | undefined;
  dispose(): void;
}

/** The layout where the side panel is a bottom sheet (app.css has the same query). */
const NARROW = '(max-aspect-ratio: 1/1)';
const COLLAPSED_KEY = 'doc-side-collapsed';
const PANE_KEY = 'doc-side-pane';
/** Full screen only: the toolbar collapsed to one row of the editing essentials. */
const BAR_KEY = 'doc-bar-collapsed';
type Pane = 'comments' | 'groups';
const PANES: [Pane, string][] = [
  ['comments', 'הערות'],
  ['groups', 'הגשות'],
];
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];
const MIN_ZOOM = ZOOMS[0];
const MAX_ZOOM = ZOOMS[ZOOMS.length - 1];
/** The step after `z` (+1) or before it (−1); a pinch leaves the zoom between steps. */
const zoomStep = (z: number, dir: 1 | -1) =>
  (dir > 0 ? ZOOMS.find((s) => s > z + 0.001) : [...ZOOMS].reverse().find((s) => s < z - 0.001)) ?? z;
const TOOLS: [Tool, string, string][] = [
  ['pin', 'הערה', 'הצבת הערה על הדף'],
  ['box', 'אזור', 'סימון אזור'],
  ['pen', 'עט', 'עט'],
  ['eraser', 'מחק', 'מחק'],
];
const COLOR_NAMES = ['כתום', 'כחול', 'ירוק'];
const DEVICE_TEXT: Record<DeviceState['state'], string> = { none: 'לא מחובר טאבלט', one: 'מחובר', unauthorized: 'יש לאשר את החיבור בטאבלט', several: 'מחוברים כמה מכשירים' };
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const messageOf = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

export function createDocView(deps: DocViewDeps): DocView {
  const { model, ops, after, exercise } = deps;
  const bodyDeps: GroupBodyDeps = { model, ops, after, pool: deps.pool, checkAndNext: deps.checkAndNext, panelFor: deps.panelFor };
  const pages = createPagesView();
  let name: string | undefined;
  let info: DocInfo | undefined;
  /** The pins drawn last, for finding a fact's pin. */
  let shownPins: PinView[] = [];
  /** The shown submission's marks; replaced on each load. */
  let store: MarksStore | undefined;
  let layer: Layer = 'main';
  let tool: Tool = 'pin';
  /** The tool the S Pen's side button switched away from, to go back to. */
  let beforeEraser: Tool | undefined;
  let color: string = INK_COLORS[0];
  let zoom = 1;
  /** Counts the loads, so an answer for a group no longer shown is dropped. */
  let seq = 0;
  let card: HTMLElement | undefined;
  /** adb's state is asked when the view first shows a group (and again after a tablet action fails). */
  let deviceChecked = false;
  /** The shown group's PDF for the share sheet, fetched when it is shown so that the tap can share it at once. */
  let shareBlob: Blob | undefined;

  const group = (): GroupView | undefined => (name ? model.view.byName.get(name) : undefined);
  const neighbours = () => {
    const order = deps.filter.visible().map((g) => g.name);
    const at = name ? order.indexOf(name) : -1;
    return { prev: at > 0 ? order[at - 1] : undefined, next: at >= 0 ? order[at + 1] : order.find((n) => n !== name) };
  };

  const button = (k: string, label: string, onclick: () => void, content?: (string | Element)[]) =>
    el('button', { class: 'btn', type: 'button', 'data-k': k, 'aria-label': label, title: label, onclick }, ...(content ?? [label]));
  const back = button('doc-back', 'רשימת הקבוצות', () => deps.close(), ['רשימה']);
  const prev = button('doc-prev', 'הקבוצה הקודמת', () => go('prev'), ['→', el('span', { class: 'bar-label' }, ' הקודמת')]);
  const next = button('doc-next', 'הקבוצה הבאה', () => go('next'), [el('span', { class: 'bar-label' }, 'הבאה '), '←']);
  const title = el('div', { class: 'doc-title' });
  /** The group's "checked" box and grade field: kept in the collapsed full-screen toolbar too. */
  let gradeBox: HTMLElement = el('div', { class: 'doc-grade' });
  const zoomOut = button('zoom-out', 'הקטנה', () => setZoom(zoomStep(zoom, -1)), ['−']);
  const zoomFit = button('zoom-fit', 'התאמה לרוחב', () => setZoom(1), ['100%']);
  const zoomIn = button('zoom-in', 'הגדלה', () => setZoom(zoomStep(zoom, 1)), ['+']);
  // Wide screens: collapses the side panel to a strip (remembered); narrow ones: opens it as a bottom sheet.
  const panelToggle = button('doc-panel', 'החלונית הצדדית: הערות והגשות', () => togglePanel(), ['חלונית']);
  const fullscreenButton = button('doc-fullscreen', 'מסך מלא', () => toggleFullscreen(), ['מסך מלא']);
  fullscreenButton.hidden = !document.fullscreenEnabled;
  const followToggle = isApp()
    ? button('follow-pc', 'מעקב אחרי המחשב', () => {
        setFollow(!followEnabled());
        drawFollow();
      })
    : null;
  const toolButtons = TOOLS.map(([k, text, label]) => button(`tool-${k}`, label, () => setTool(k), [text]));
  const swatches = INK_COLORS.map((c, i) =>
    el('button', { class: 'swatch', type: 'button', 'data-k': `color-${i}`, 'aria-label': `צבע ${COLOR_NAMES[i]}`, title: COLOR_NAMES[i], style: `--swatch: ${c}`, onclick: () => setColor(c) }),
  );
  // One size for every comment written in red, on every device and in the export (the exercise's DocSettings).
  let textSize: number = DEFAULT_DOC_SETTINGS.textSize;
  const textSmaller = button('text-smaller', 'הקטנת הכיתוב האדום', () => stepTextSize(-1), ['א−']);
  const textLarger = button('text-larger', 'הגדלת הכיתוב האדום', () => stepTextSize(1), ['א+']);
  const textSizeBox = el('div', { class: 'doc-textsize', role: 'group', 'aria-label': 'גודל הכיתוב האדום' }, textSmaller, textLarger);
  const markUndo = button('mark-undo', 'ביטול הסימון האחרון', () => void store?.undo(), [icon('undo'), el('span', { class: 'bar-label' }, 'ביטול סימון')]);
  const tools = el('div', { class: 'doc-tools' }, ...toolButtons, el('div', { class: 'swatches' }, ...swatches), textSizeBox, markUndo);
  const pushButton = button('tablet-push', 'שליחה לטאבלט', () => void tabletPush(), [icon('upload'), 'שליחה לטאבלט']);
  const pullButton = button('tablet-pull', 'משיכה מהטאבלט', () => void tabletPull(), [icon('download'), 'משיכה מהטאבלט']);
  const layerMain = button('layer-main', 'הקובץ המקורי', () => setLayer('main'), ['מקור']);
  const layerTablet = button('layer-tablet', 'העותק מהטאבלט', () => setLayer('tablet'), ['מהטאבלט']);
  const layers = el('div', { class: 'doc-layers', role: 'group', 'aria-label': 'איזה עותק מוצג' }, layerMain, layerTablet);
  const dropButton = button('tablet-drop', 'מחיקת עותק הטאבלט', () => void tabletDrop(), [icon('trash')]);
  // In the app, Samsung Notes through the share sheet (no adb needed): when the browser can share a PDF file.
  const canShareFiles = isApp() && !!navigator.canShare?.({ files: [new File([], 'x.pdf', { type: 'application/pdf' })] });
  const shareButton = canShareFiles ? button('tablet-share', 'פתיחה ב-Samsung Notes (שיתוף)', () => void tabletShare(), [icon('upload'), 'פתיחה ב-Samsung Notes']) : null;
  // Push and pull show once adb is known to be installed; the layers and the drop button once there is a tablet copy.
  pushButton.hidden = pullButton.hidden = true;
  const tablet = el('div', { class: 'doc-tablet' }, pushButton, pullButton, shareButton, layers, dropButton);
  const exportButton = button('export', 'ייצוא PDF מוער לסטודנט (העמודים עם ההערות, והמשוב בסוף)', () => void exportPdf(), [icon('download'), 'ייצוא PDF מוער']);
  const barToggle = button('doc-bar', '', () => toggleBar(), [icon('chevron')]);
  // What the collapsed full-screen toolbar leaves out: it keeps the tools, zoom, prev/next and the panel's toggle.
  for (const extra of [back, exportButton, tablet, followToggle, fullscreenButton]) extra?.classList.add('bar-extra');
  const toolbar = el('div', { class: 'doc-toolbar' }, back, prev, title, gradeBox, next, tools, el('div', { class: 'doc-zoom' }, zoomOut, zoomFit, zoomIn), exportButton, tablet, followToggle, panelToggle, fullscreenButton, barToggle);
  /** The group's panel, drawn again on each change; the side panel around it stays. */
  let groupBox: HTMLElement = el('div', { class: 'doc-group' });
  const bank = createBank({
    model,
    pool: deps.pool,
    add: (no) => {
      const g = group();
      if (g) after(ops.add(g.name, no), g.name);
    },
    dropAt: (no, x, y) => {
      const hit = pages.pageAt(x, y);
      if (hit) writeAt(no, hit);
    },
    onSelect: (no) => {
      if (no === undefined) return;
      setTool('pin');
      // The bottom sheet covers the pages: it closes, for the tap on the page.
      element.classList.remove('panel-open');
      toast('הקישו על הדף כדי למקם את ההערה');
    },
  });
  const factsPanel = createFactsPanel({ reveal: (f) => revealFact(f) });
  const groupsPanel = createGroupsPanel({
    model,
    filter: deps.filter,
    current: () => name,
    open: (n) => {
      // The bottom sheet covers the pages: it closes on the choice.
      element.classList.remove('panel-open');
      if (n !== name) view.show(n);
    },
    setChecked: (n, on) => after(ops.setChecked(n, on), n),
  });
  // The collapsed panel's strip: one button per pane, each opens the panel on it.
  const strip = el(
    'div',
    { class: 'doc-strip' },
    PANES.map(([p, text]) =>
      el('button', { class: 'btn doc-expand', type: 'button', 'data-k': p === 'comments' ? 'doc-expand' : 'doc-expand-groups', 'aria-label': `פתיחת ה${text}`, title: `פתיחת ה${text}`, onclick: () => openPane(p) }, text),
    ),
  );
  const paneTabs = PANES.map(([p, text]) =>
    el('button', { class: 'side-tab', type: 'button', role: 'tab', 'data-k': `side-${p}`, 'aria-controls': `doc-pane-${p}`, onclick: () => setPane(p) }, text),
  );
  const side = el(
    'aside',
    { class: 'doc-side', 'aria-label': 'החלונית הצדדית' },
    strip,
    el('div', { class: 'side-tabs', role: 'tablist', 'aria-label': 'מה מוצג בחלונית' }, paneTabs),
    el('div', { class: 'side-pane', id: 'doc-pane-comments', role: 'tabpanel', 'data-pane': 'comments' }, groupBox, factsPanel.element, bank.element),
    el('div', { class: 'side-pane', id: 'doc-pane-groups', role: 'tabpanel', 'data-pane': 'groups' }, groupsPanel.element),
  );
  const element = el('section', { class: 'doc-view', hidden: true, 'aria-label': 'בדיקה על הקובץ' }, toolbar, el('div', { class: 'doc-layout' }, pages.element, side));
  element.classList.toggle('side-collapsed', localStorage.getItem(COLLAPSED_KEY) === '1');
  element.classList.toggle('bar-collapsed', localStorage.getItem(BAR_KEY) === '1');

  /** Shows a pane of the side panel (remembered). */
  function setPane(p: Pane): void {
    side.dataset.pane = p;
    paneTabs.forEach((t, i) => t.setAttribute('aria-selected', String(PANES[i][0] === p)));
    localStorage.setItem(PANE_KEY, p);
    if (p === 'groups') groupsPanel.reveal();
  }
  /** Opens the collapsed panel on a pane. */
  function openPane(p: Pane): void {
    setPane(p);
    if (element.classList.contains('side-collapsed')) togglePanel();
  }

  function toggleBar(): void {
    localStorage.setItem(BAR_KEY, element.classList.toggle('bar-collapsed') ? '1' : '0');
    drawBar();
  }
  function drawBar(): void {
    const collapsed = element.classList.contains('bar-collapsed');
    const label = collapsed ? 'הרחבת סרגל הכלים' : 'צמצום סרגל הכלים';
    barToggle.title = label;
    barToggle.setAttribute('aria-label', label);
    barToggle.setAttribute('aria-expanded', String(!collapsed));
  }

  function togglePanel(): void {
    if (matchMedia(NARROW).matches) {
      element.classList.toggle('panel-open');
      return;
    }
    const collapsed = element.classList.toggle('side-collapsed');
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  }
  function toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else element.requestFullscreen().catch(() => toast('לא ניתן לעבור למסך מלא'));
  }
  const onFullscreen = () => fullscreenButton.setAttribute('aria-pressed', String(document.fullscreenElement === element));
  document.addEventListener('fullscreenchange', onFullscreen);
  onFullscreen();
  // Esc unselects the bank's comment waiting to be placed.
  const onSelectEscape = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && bank.selected() !== undefined) bank.select(undefined);
  };
  document.addEventListener('keydown', onSelectEscape);

  function setTool(t: Tool): void {
    tool = t;
    if (t !== 'pin') bank.select(undefined);
    pages.element.dataset.tool = t;
    toolButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(TOOLS[i][0] === t)));
    swatches.forEach((s) => (s.hidden = t !== 'pen'));
    closeCard();
    closePicker();
  }
  function drawFollow(): void {
    followToggle?.setAttribute('aria-pressed', String(followEnabled()));
  }
  drawFollow();

  /** Shows the written comments at `size`; the buttons stop at the ends of the steps. */
  function drawTextSize(size: number): void {
    textSize = size;
    pages.setTextSize(size);
    const percent = `${Math.round((size / WRITTEN_SIZE) * 100)}%`;
    textSmaller.title = `הקטנת הכיתוב האדום (${percent})`;
    textLarger.title = `הגדלת הכיתוב האדום (${percent})`;
    textSmaller.disabled = size <= WRITTEN_SIZES[0];
    textLarger.disabled = size >= WRITTEN_SIZES[WRITTEN_SIZES.length - 1];
  }
  /** The next step up (+1) or down (−1), saved for the exercise; a failed save goes back to the saved size. */
  function stepTextSize(dir: 1 | -1): void {
    const next = dir > 0 ? WRITTEN_SIZES.find((s) => s > textSize + 1e-6) : [...WRITTEN_SIZES].reverse().find((s) => s < textSize - 1e-6);
    if (next === undefined) return;
    drawTextSize(next);
    api<DocSettings>('PUT', `/api/exercises/${encodeURIComponent(exercise)}/doc-settings`, { textSize: next }).catch((error: unknown) => {
      toast(messageOf(error, 'שמירת גודל הכיתוב נכשלה'));
      loadSettings();
    });
  }
  function loadSettings(): void {
    api<DocSettings>('GET', `/api/exercises/${encodeURIComponent(exercise)}/doc-settings`).then((s) => drawTextSize(s.textSize), () => {});
  }

  function setColor(c: string): void {
    color = c;
    swatches.forEach((s, i) => s.setAttribute('aria-pressed', String(INK_COLORS[i] === c)));
  }

  const submissionUrl = (g: GroupView) => `/api/exercises/${encodeURIComponent(exercise)}/submissions/${encodeURIComponent(g.r.id)}`;

  // ---------- the tablet (adb + Samsung Notes)

  /** The adb buttons show when adb is installed; their titles say what adb sees. */
  function checkDevice(): void {
    api<DeviceState>('GET', '/api/tablet').then(
      (s) => {
        pushButton.hidden = pullButton.hidden = !s.adb;
        const text = s.state === 'one' ? `${DEVICE_TEXT.one}: ${s.model ?? 'טאבלט'}` : DEVICE_TEXT[s.state];
        pushButton.title = `שליחה לטאבלט (${text})`;
        pullButton.title = `משיכה מהטאבלט (${text})`;
      },
      () => {},
    );
  }

  function drawLayers(): void {
    const has = !!info?.tabletPages;
    layers.hidden = !has;
    dropButton.hidden = !has;
    layerMain.setAttribute('aria-pressed', String(layer === 'main'));
    layerTablet.setAttribute('aria-pressed', String(layer === 'tablet'));
  }

  function setLayer(l: Layer): void {
    const g = group();
    if (!g || !info?.pdf || (l === 'tablet' && !info.tabletPages)) return;
    layer = l;
    pages.setDoc(exercise, g.r.id, info, l);
    drawPins();
    drawLayers();
  }

  /** Runs a tablet action with `button` busy; a failure is a toast (and adb's state is asked again). */
  async function tabletAction(button: HTMLButtonElement, fallback: string, action: (g: GroupView) => Promise<void>): Promise<void> {
    const g = group();
    if (!g || !info?.pdf) return;
    setBusy(button, true);
    try {
      await action(g);
    } catch (error) {
      toast(messageOf(error, fallback));
      checkDevice();
    } finally {
      setBusy(button, false);
    }
  }
  const tabletPush = () =>
    tabletAction(pushButton, 'השליחה לטאבלט נכשלה', async (g) => {
      const r = await api<{ opened: boolean; path: string }>('POST', `${submissionUrl(g)}/tablet/push`);
      toast(r.opened ? 'הקובץ נפתח ב-Samsung Notes בטאבלט' : `הקובץ נשלח ל-${r.path} – פתחו אותו מ"הקבצים שלי" ב-Samsung Notes`);
    });
  const tabletPull = () =>
    tabletAction(pullButton, 'המשיכה מהטאבלט נכשלה', async (g) => {
      await api('POST', `${submissionUrl(g)}/tablet/pull`);
      toast('העותק מהטאבלט נטען');
      load(g);
    });
  /** Hands the PDF to the share sheet (Samsung Notes); the note comes back through the app's share target (#/share). */
  async function tabletShare(): Promise<void> {
    const g = group();
    if (!g || !shareBlob) return;
    try {
      // Called before any other await, so the tap's user activation still holds.
      await navigator.share({ files: [new File([shareBlob], `${exercise}-${g.r.id}.pdf`, { type: 'application/pdf' })] });
    } catch (error) {
      if ((error as DOMException | null)?.name !== 'AbortError') toast('השיתוף נכשל');
      return;
    }
    api('POST', `${submissionUrl(g)}/tablet/shared`).catch(() => {});
  }
  const tabletDrop = () =>
    tabletAction(dropButton, 'המחיקה נכשלה', async (g) => {
      if (!confirm('למחוק את העותק שנמשך מהטאבלט? הסימונים שבממשק נשארים.')) return;
      await api('DELETE', `${submissionUrl(g)}/tablet`);
      load(g);
    });

  /** Saves what is waiting, has the server write the PDF, and downloads it. */
  async function exportPdf(): Promise<void> {
    const g = group();
    if (!g || !info?.pdf) return;
    setBusy(exportButton, true);
    try {
      await deps.flush();
      await store?.settled();
      const { file } = await api<{ file: string }>('POST', `${submissionUrl(g)}/annotated`);
      const link = el('a', { href: `/files/results/${encodeURIComponent(exercise)}/${file.split('/').map(encodeURIComponent).join('/')}`, download: '' });
      document.body.append(link);
      link.click();
      link.remove();
    } catch (error) {
      toast(messageOf(error, 'הייצוא נכשל'));
    } finally {
      setBusy(exportButton, false);
    }
  }

  function go(which: 'prev' | 'next'): void {
    const target = neighbours()[which];
    if (target) view.show(target);
  }

  /** Zooms keeping the point (clientX, clientY) in place: by default the middle of the pages. */
  function setZoom(z: number, clientX?: number, clientY?: number): void {
    zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    zoomFit.textContent = `${Math.round(zoom * 100)}%`;
    const r = pages.element.getBoundingClientRect();
    pages.zoomAt(zoom, clientX ?? r.left + r.width / 2, clientY ?? r.top + r.height / 2);
  }

  function drawTitle(g: GroupView | undefined): void {
    const parts = [
      el('span', { class: 'name', dir: 'auto' }, g?.name ?? name ?? ''),
      g?.students.length ? el('span', { class: 'ids num' }, g.students.join(' · ')) : null,
    ];
    title.replaceChildren(...parts.filter((p): p is HTMLSpanElement => p !== null));
    const check = g ? checkButton(g, (on) => after(ops.setChecked(g.name, on), g.name)) : null;
    if (check) check.dataset.k = 'bar-check';
    // swap keeps the focus in the grade field across redraws (a change, another device).
    const nextBox = el('div', { class: 'doc-grade' }, check, g ? gradeStepper(g, { ops, after }, 'bar-grade') : null);
    swap(gradeBox, nextBox);
    gradeBox = nextBox;
    const { prev: p, next: n } = neighbours();
    prev.disabled = !p;
    next.disabled = !n;
  }

  /** A comment's text as the group shows it: its flag's (hand edits included), else its suggestion's, else the table's. */
  function commentText(g: GroupView, no: number): string {
    return g.r.flags.find((f) => f.no === no)?.text ?? g.suggestions.find((s) => s.no === no)?.text ?? model.view.comments.find((c) => c.no === no)?.text ?? '';
  }

  function drawPins(): void {
    markUndo.disabled = !store?.canUndo();
    const g = group();
    if (!g || !info?.pdf) return;
    const marks: Mark[] = store?.marks ?? [];
    pages.setMarks(marks);
    shownPins = pinsFor(g, info, marks, (no) => commentText(g, no));
    pages.setPins(shownPins);
  }

  /** Scrolls the pages to a fact of the checklist: the pin about it, else its page; the pin then flashes. */
  function revealFact(f: FactCheck): void {
    const pin = shownPins.find((p) => p.facts?.includes(f.id));
    const page = pin?.page ?? f.page;
    const box = page ? pages.pageBox(page) : undefined;
    if (!box) return;
    // The bottom sheet covers the pages: it closes, as on choosing a group.
    element.classList.remove('panel-open');
    const host = pages.element.getBoundingClientRect();
    const [x, y] = pin ? [box.left + pin.x * box.width, box.top + pin.y * box.height] : [host.left + host.width / 2, box.top];
    pages.element.scrollBy({ left: x - host.left - host.width / 2, top: y - host.top - host.height / 3, behavior: 'smooth' });
    if (!pin) return;
    const button = [...pages.element.querySelectorAll('.pin')].find((b) => {
      const shown = pages.pinOf(b);
      return shown?.no === pin.no && shown.item === pin.item && shown.markId === pin.markId;
    });
    button?.classList.remove('flash');
    void (button as HTMLElement | undefined)?.offsetWidth;
    button?.classList.add('flash');
  }

  // ---------- marking

  /**
   * Puts the comment `no` on the group when it is neither one of its comments nor a pending AI suggestion (placing a
   * suggestion never accepts it). Returns what undoes that with the mark: removes the comment if it is still there
   * with no values typed for it.
   */
  function ensureFlag(no: number): (() => void) | undefined {
    const g = group();
    if (!g || g.r.flags.some((f) => f.no === no) || g.suggestions.some((s) => s.no === no && s.status === 'pending')) return undefined;
    const groupName = g.name;
    if (!ops.add(groupName, no)) return undefined;
    after(true, groupName);
    return () => {
      const own = model.edits.groups?.[groupName]?.flags?.[no];
      const there = model.view.byName.get(groupName)?.r.flags.some((f) => f.no === no);
      if (there && own?.points === undefined && own?.detail === undefined) after(ops.remove(groupName, no), groupName);
    };
  }

  /**
   * Writing the comment `no` on a page of group `name` deducts it: once more when the group has it, else it goes on the
   * group (unless it is a pending AI suggestion: placing one never accepts it). Returns whether it deducted.
   */
  function deduct(name: string, no: number): boolean {
    const g = model.view.byName.get(name);
    if (!g) return false;
    const changed = g.r.flags.some((f) => f.no === no)
      ? ops.deductAgain(name, no)
      : !g.suggestions.some((s) => s.no === no && s.status === 'pending') && ops.add(name, no);
    after(changed, name);
    return changed;
  }
  const giveBack = (name: string, no: number) => after(ops.giveBack(name, no), name);

  /**
   * A comment from the bank (dropped there, or selected and then tapped) is written on the page in red, and deducted
   * each time. Deleting the text (or undoing it) gives the points back.
   */
  function writeAt(no: number, at: { page: number; x: number; y: number }): void {
    const name = group()?.name;
    const deducts = !!name && deduct(name, no);
    const mark: PinMark = { id: newMarkId(), kind: 'pin', page: at.page, x: round4(at.x), y: round4(at.y), no, written: true, ...(deducts ? { deducts: true } : {}) };
    void store?.add(mark, deducts ? () => giveBack(name!, no) : undefined);
  }

  /** Deletes a mark; red text that deducted gives its points back (and takes them again if the delete is undone). */
  function deleteMark(markId: string): void {
    const m = store?.marks.find((x) => x.id === markId);
    const name = group()?.name;
    if (m?.kind !== 'pin' || !m.deducts || !name) return void store?.remove(markId);
    giveBack(name, m.no);
    void store?.remove(markId, () => deduct(name, m.no));
  }

  function pick(screen: DOMRect, allowNone: boolean, onPick: (s: MarksStore, no: number | undefined) => void): void {
    const g = group();
    const s = store;
    if (!g || !s) return;
    closeCard();
    openPicker(screen, {
      g,
      comments: model.view.comments,
      allowNone,
      onPick: (no) => {
        if (s === store) onPick(s, no);
      },
    });
  }

  const marking = attachTools(pages, {
    tool: () => tool,
    color: () => color,
    onPinAt: (at, screen) => {
      const selected = bank.selected();
      if (selected === undefined)
        return pick(screen, false, (s, no) => {
          if (no !== undefined) void s.add({ id: newMarkId(), kind: 'pin', page: at.page, x: round4(at.x), y: round4(at.y), no }, ensureFlag(no));
        });
      bank.select(undefined);
      writeAt(selected, at);
    },
    onBox: (box, screen) =>
      pick(screen, true, (s, no) => void s.add({ id: newMarkId(), kind: 'box', ...box, ...(no === undefined ? {} : { no }) }, no === undefined ? undefined : ensureFlag(no))),
    onInk: (ink) => void store?.add({ id: newMarkId(), kind: 'ink', ...ink }),
    onErase: (markId) => void store?.remove(markId),
    onPinMove: (pin, to) => {
      const stored = pin.markId ? store?.marks.find((m) => m.id === pin.markId) : undefined;
      // Only the place: the grade edits are never touched (an AI suggestion stays pending).
      if (stored?.kind === 'pin') void store?.update({ ...stored, ...to });
      else void store?.add({ id: newMarkId(), kind: 'pin', ...to, no: pin.no, ...(pin.item !== undefined ? { item: pin.item } : {}) });
    },
    onIdle: () => followWaiting(),
    zoom: () => zoom,
    onZoom: (z, x, y) => setZoom(z, x, y),
    // The side button toggles the eraser; a second click goes back to the tool before it.
    onSideButton: () => {
      if (tool !== 'eraser') {
        beforeEraser = tool;
        setTool('eraser');
      } else setTool(beforeEraser ?? 'pen');
    },
  });

  // ---------- the pin's card

  function closeCard(): void {
    card?.remove();
    card = undefined;
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onEscape, true);
  }
  /** A tap outside only closes the card (a tap on another pin opens that one's card). */
  function onOutside(e: Event): void {
    if (!card || card.contains(e.target as Node) || (e.target as Element).closest?.('.pin')) return;
    closeCard();
    e.stopPropagation();
  }
  function onEscape(e: KeyboardEvent): void {
    if (e.key === 'Escape') closeCard();
  }

  function openCard(pin: PinView, at: DOMRect): void {
    closeCard();
    const g = group();
    if (!g) return;
    const flag = g.r.flags.find((f) => f.no === pin.no);
    const suggestion = g.suggestions.find((s) => s.no === pin.no);
    const text = commentText(g, pin.no);
    const act = (run: () => boolean) => () => {
      closeCard();
      after(run(), g.name);
    };
    // The item this pin is about, when the comment has several (one of an AI suggestion's places).
    const item = pin.label ? el('p', { class: 'sug-item', dir: 'auto' }, el('b', {}, pin.label)) : null;
    // One item of a suggestion with several is decided alone too.
    const itemRow =
      suggestion && pin.item !== undefined && hasItems(suggestion)
        ? el('div', { class: 'card-actions card-item' }, itemActions(g, suggestion, pin.item, ops, (did, n) => (closeCard(), after(did, n))))
        : null;
    const body =
      suggestion?.status === 'pending' && !flag
        ? [
            item,
            suggestion.detail ? el('p', { class: 'sug-detail', dir: 'auto' }, suggestion.detail) : null,
            el('p', { class: 'sug-evidence', dir: 'auto' }, suggestion.evidence),
            el('p', { class: 'sug-reason', dir: 'auto' }, el('b', {}, 'הסיבה: '), suggestion.reason),
            el(
              'div',
              { class: 'card-actions' },
              el('span', { class: 'num minus' }, `−${fmt(suggestion.points)}`),
              el('button', { class: 'btn small primary', type: 'button', 'data-k': 'pin-accept', onclick: act(() => ops.acceptSuggestion(g.name, pin.no)) }, icon('check'), hasItems(suggestion) ? 'אישור הכל' : 'אישור'),
              el('button', { class: 'btn small', type: 'button', 'data-k': 'pin-reject', onclick: act(() => ops.rejectSuggestion(g.name, pin.no)) }, hasItems(suggestion) ? 'דחיית הכל' : 'דחייה'),
            ),
            itemRow,
          ]
        : flag
          ? [item, el('p', {}, el('span', { class: 'num minus' }, `−${fmt(flag.points)}`), flag.detail ? el('span', { dir: 'auto' }, ` · ${flag.detail}`) : null), itemRow]
          : [el('p', { class: 'label' }, 'ההערה כבר לא מופיעה בקבוצה')];
    const markId = pin.markId;
    card = el(
      'div',
      { class: 'pin-card', role: 'dialog', 'aria-label': `הערה ${pin.no}` },
      el('div', { class: 'card-head' }, num(pin.no, 'no'), el('strong', { dir: 'auto' }, text), el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'סגירה', 'data-k': 'pin-close', onclick: closeCard }, icon('x'))),
      ...body,
      // The pin's place only: the comment stays on the group.
      markId
        ? el('button', { class: 'btn small ghost', type: 'button', 'data-k': 'pin-delete', onclick: () => (closeCard(), deleteMark(markId)) }, icon('trash'), pin.written !== undefined ? 'מחיקת הכיתוב מהעמוד' : 'מחיקת המיקום')
        : null,
    );
    element.append(card);
    // Beside the pin, kept on screen.
    const width = Math.min(360, innerWidth - 16);
    card.style.width = `${width}px`;
    card.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, at.left + at.width / 2 - width / 2))}px`;
    const below = at.bottom + 8;
    card.style.top = `${below + card.offsetHeight > innerHeight - 8 ? Math.max(8, at.top - card.offsetHeight - 8) : below}px`;
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onEscape, true);
  }
  pages.onPinTap = openCard;

  // ---------- loading a group's submission

  function load(g: GroupView): void {
    const my = ++seq;
    marking.stopFling();
    info = undefined;
    store = undefined;
    shownPins = [];
    bank.select(undefined);
    factsPanel.render(undefined);
    closePicker();
    exportButton.disabled = pushButton.disabled = pullButton.disabled = true;
    drawLayers();
    pages.setMessage('טוען את הקובץ…');
    shareBlob = undefined;
    if (shareButton) {
      shareButton.disabled = true;
      fetch(`${submissionUrl(g)}/tablet/pdf`)
        .then((r) => (r.ok ? r.blob() : undefined))
        .then((blob) => {
          if (my !== seq) return;
          shareBlob = blob;
          shareButton.disabled = !blob;
        })
        .catch(() => {});
    }
    api<DocInfo>('GET', `${submissionUrl(g)}/doc`).then(
      (i) => {
        if (my !== seq) return;
        info = i;
        layer = i.layer;
        factsPanel.render(i.facts);
        exportButton.disabled = pushButton.disabled = pullButton.disabled = !i.pdf;
        if (!i.pdf) pages.setMessage('אין קובץ PDF להגשה זו');
        else pages.setDoc(exercise, g.r.id, i, layer);
        drawLayers();
        const s = new MarksStore(exercise, g.r.id, () => {
          if (s === store) drawPins();
        });
        store = s;
        s.reset(i.marks);
      },
      (error: unknown) => {
        if (my === seq) pages.setMessage(messageOf(error, 'טעינת הקובץ נכשלה'));
      },
    );
  }

  const view: DocView = {
    element,
    show(target) {
      if (!deviceChecked) checkDevice();
      deviceChecked = true;
      closeCard();
      name = target;
      const hash = `#/ex/${encodeURIComponent(exercise)}/grades/${encodeURIComponent(target)}/doc`;
      if (location.hash !== hash) history.replaceState(history.state, '', hash);
      deps.shown(target);
      const g = group();
      view.redraw();
      if (g) load(g);
      else pages.setMessage('אין קבוצה כזו');
    },
    redraw() {
      const g = group();
      drawTitle(g);
      const next = el('div', { class: 'doc-group' }, g ? groupBody(g, bodyDeps) : null);
      swap(groupBox, next);
      groupBox = next;
      bank.render(g);
      groupsPanel.render();
      drawPins();
    },
    follow(target) {
      closeCard();
      closePicker();
      if (marking.busy() || typingIn(element)) return 'later';
      if (target !== name) view.show(target);
      return true;
    },
    onMarksChanged(id) {
      if (group()?.r.id === id) void store?.reload();
    },
    onSettingsChanged: () => loadSettings(),
    current: () => name,
    dispose() {
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('keydown', onSelectEscape);
      if (document.fullscreenElement === element) void document.exitFullscreen().catch(() => {});
      seq++;
      store = undefined;
      closeCard();
      closePicker();
      marking.detach();
    },
  };
  setTool('pin');
  setColor(color);
  drawTextSize(textSize);
  loadSettings();
  setPane(localStorage.getItem(PANE_KEY) === 'groups' ? 'groups' : 'comments');
  drawBar();
  return view;
}
