// The exercise's grades tab (ported from the standalone grades viewer): every group with its panel (group-body.ts: comments, the AI's
// suggestions, the submission panel, hand edits), the comments table, undo/redo, check-and-next and copying the feedback. The data comes from the server; each
// change is saved by GradesSync about 800 ms later and the server rebuilds the reports.
import type { SheetChanges, SheetCommentChange, SheetGroupChange } from '../../../grader/sheet-changes';
import { MEMBERS_CHANGED } from '../../../grader/moodle/result-members';
import type { GuiEvent } from '../../events';
import { api, ApiError } from '../api';
import { el, fmt, icon, loading as loadingLine, num, plural, scheduleRender, setBusy, swap, toast } from '../dom';
import { onEvent } from '../events';
import { createDocView } from '../doc/view';
import { announceFocus, followTarget, typingIn } from '../focus';
import { groupBody, REVIEW, type GroupBodyDeps } from './group-body';
import { GradesModel, type GroupView } from './model';
import { createPool } from './pool';
import { submissionPanel } from './submission-panel';
import { GradesSync, type ExcelState, type GradesResponse, type SyncStatus } from './sync';


type Filter = 'all' | 'deduct' | 'review' | 'ai' | 'edited' | 'unchecked' | 'checked';
type Sort = 'group' | 'asc' | 'desc';

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'הכול' },
  { key: 'deduct', label: 'עם הורדות' },
  { key: 'review', label: 'לבדיקה ידנית' },
  { key: 'ai', label: 'הצעות AI' },
  { key: 'edited', label: 'נערכו' },
  { key: 'unchecked', label: 'לא נבדקו' },
  { key: 'checked', label: 'נבדקו' },
];

const SORTS: { key: Sort; label: string }[] = [
  { key: 'group', label: 'מיון: קבוצה' },
  { key: 'asc', label: 'מיון: ציון מהנמוך לגבוה' },
  { key: 'desc', label: 'מיון: ציון מהגבוה לנמוך' },
];

const gradeClass = (grade: number | undefined) => (grade === undefined ? '' : grade >= 90 ? 'good' : grade >= 70 ? 'mid' : 'low');
const messageOf = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

interface MountedTab {
  /** `id`: the submission, for 'marks'. */
  onChanged(what: Extract<GuiEvent, { type: 'changed' }>['what'], id?: string): void;
  onRebuild(e: Extract<GuiEvent, { type: 'rebuild' }>): void;
  reload(): void;
  dispose(): void;
}

/**
 * Renders the grades tab of `exercise` into `root`; `openGroup` (the deep link #/ex/<ex>/grades/<group>)
 * opens that group. Returns the cleanup: it removes every listener and saves a change still waiting.
 */
export function renderGradesTab(root: HTMLElement, exercise: string, openGroup?: string, view?: string): () => void {
  let disposed = false;
  let tab: MountedTab | undefined;
  let loading = false;
  /** A change event came while loading: the answer may predate it. */
  let missed = false;
  root.append(loadingLine('טוען ציונים…'));

  const load = () => {
    loading = true;
    missed = false;
    api<GradesResponse>('GET', `/api/exercises/${encodeURIComponent(exercise)}/grades`).then(
      (body) => {
        loading = false;
        if (disposed) return;
        root.replaceChildren();
        tab = mountTab(root, exercise, body, openGroup, view);
        if (missed) tab.reload();
      },
      (error: unknown) => {
        loading = false;
        if (disposed) return;
        if (missed) return load();
        const noResults = error instanceof ApiError && error.status === 404;
        root.replaceChildren(el('p', { class: noResults ? 'placeholder' : 'error', role: 'alert' }, messageOf(error, 'טעינת הציונים נכשלה')));
      },
    );
  };

  // Subscribed before the data arrives, so the cleanup removes them whenever it runs.
  const offs = [
    onEvent('changed', (e) => {
      if (e.exercise !== exercise) return;
      // A submission's marks: only the document view cares (never a reason to load the grades).
      if (e.what === 'marks') return tab?.onChanged(e.what, e.id);
      if (tab) tab.onChanged(e.what);
      else if (loading) missed = true;
      else load(); // e.g. the first grading of this exercise just finished
    }),
    onEvent('rebuild', (e) => {
      if (e.exercise === exercise) tab?.onRebuild(e);
    }),
  ];
  load();
  return () => {
    disposed = true;
    offs.forEach((off) => off());
    tab?.dispose();
  };
}

function mountTab(root: HTMLElement, exercise: string, body: GradesResponse, openGroup?: string, initialView?: string): MountedTab {
  const model = new GradesModel(body.base, body.edits);
  const ops = model.ops;
  const apiBase = `/api/exercises/${encodeURIComponent(exercise)}`;
  const ui = { query: '', sort: 'group' as Sort, filter: 'all' as Filter, openName: null as string | null, view: 'list' as 'list' | 'doc' };
  const itemNodes = new Map<string, HTMLElement>();
  const panels = new Map<string, HTMLElement>();
  let disposed = false;
  let statusKind: SyncStatus | 'warn' | undefined;
  /** A save went out and the reports were not rebuilt since. */
  let reportsStale = false;

  // ---------- the page's frame

  const undoButton = el('button', { class: 'icon-btn', type: 'button', id: 'undo', title: 'ביטול (Ctrl+Z)', 'aria-label': 'ביטול', onclick: () => undo() }, icon('undo'));
  const redoButton = el('button', { class: 'icon-btn', type: 'button', id: 'redo', title: 'חזרה (Ctrl+Y)', 'aria-label': 'חזרה', onclick: () => redo() }, icon('redo'));
  const gradesLink = el('a', { class: 'btn', id: 'download', href: `${apiBase}/grades.xlsx`, download: 'grades.xlsx', title: 'הורדת grades.xlsx עם העריכות הידניות' }, icon('download'), 'grades.xlsx');
  gradesLink.addEventListener('click', (e) => void download(e, gradesLink));
  const status = el('p', { class: 'status', id: 'status', 'aria-live': 'polite', hidden: true });
  const resultsBanner = el(
    'div',
    { class: 'banner', id: 'results-banner', role: 'status', hidden: true },
    el('span', {}, 'תוצאות בדיקה חדשות'),
    el('button', { class: 'btn small', type: 'button', onclick: () => sync.refreshResults() }, 'רענון'),
  );
  const excelBox = el('section', { class: 'warning excel', id: 'excel', 'aria-label': 'שינויים ב-Excel', hidden: true });
  const stats = el('section', { class: 'stats', id: 'stats', 'aria-label': 'סיכום' });
  const search = el('input', { type: 'search', id: 'search', placeholder: 'חיפוש: קבוצה, ת״ז, טקסט, או #43 למספר הערה', 'aria-label': 'חיפוש' });
  const sortSelect = el('select', { id: 'sort', 'aria-label': 'מיון' }, SORTS.map((s) => el('option', { value: s.key }, s.label)));
  const chips = el(
    'div',
    { class: 'chips', id: 'filters', role: 'group', 'aria-label': 'סינון' },
    FILTERS.map((f) => el('button', { class: 'chip', type: 'button', 'data-filter': f.key, 'aria-pressed': String(f.key === 'all') }, f.label)),
  );
  const count = el('span', { class: 'count', id: 'count', 'aria-live': 'polite' });
  let list = el('div', { class: 'list', id: 'list' });
  /** The list and its tools: hidden while the document view shows. */
  const listArea = el('div', { class: 'list-area' }, stats, el('div', { class: 'tools' }, search, sortSelect, chips), el('div', { class: 'meta' }, count), list);
  const viewToggle = el('button', { class: 'btn', type: 'button', id: 'view-toggle', onclick: () => setView(ui.view === 'doc' ? 'list' : 'doc') }, 'בדיקה על הקובץ');

  const after = (changed: boolean, name?: string) => {
    if (changed) afterChange(name);
  };
  const pool = createPool({
    model,
    changed: (changed) => after(changed),
    showGroups: (no) => {
      pool.close();
      ui.query = `#${no}`;
      search.value = ui.query;
      setFilter('all');
      renderList();
    },
  });

  const { meta } = model.base;
  root.append(
    el(
      'header',
      { class: 'top' },
      el('div', {}, el('h2', { class: 'grades-title' }, meta.title), el('p', { class: 'sub' }, `טבלת הערות – גרסה ${meta.commentsVersion}`)),
      el(
        'div',
        { class: 'actions' },
        undoButton,
        redoButton,
        viewToggle,
        el('button', { class: 'btn', type: 'button', id: 'open-pool', onclick: () => pool.open() }, 'טבלת הערות'),
        gradesLink,
      ),
    ),
    status,
    resultsBanner,
    excelBox,
    listArea,
    pool.dialog,
  );

  // ---------- drawing (deferred a tick, so a change that moves the focus is finished first)

  const queue = { all: false, items: new Set<string>(), pool: false };
  function flush(): void {
    if (disposed) return;
    const { all, items, pool: poolToo } = queue;
    queue.all = false;
    queue.items = new Set();
    queue.pool = false;
    if (ui.view === 'doc') doc.redraw();
    else if (all) renderList();
    else for (const name of items) renderItem(name);
    if (poolToo && pool.dialog.open) pool.render();
  }
  function schedule(name?: string): void {
    if (name) queue.items.add(name);
    else queue.all = true;
    queue.pool = true;
    scheduleRender(flush);
  }

  function updateChrome(): void {
    undoButton.disabled = !model.undoStack.length;
    redoButton.disabled = !model.redoStack.length;
  }

  /** After every change of the model: saved about 800 ms later; `name` redraws only that group. */
  function afterChange(name?: string): void {
    updateChrome();
    sync.changed();
    schedule(name);
  }

  function undo(): void {
    if (model.undo()) afterChange();
  }
  function redo(): void {
    if (model.redo()) afterChange();
  }

  function setStatus(kind: SyncStatus | 'warn', text: string): void {
    statusKind = kind;
    status.textContent = text;
    status.className = `status ${{ saving: '', saved: 'ok', error: 'error', conflict: 'warn', warn: 'warn' }[kind]}`.trim();
    status.hidden = false;
  }

  const sync = new GradesSync(
    model,
    exercise,
    (kind, text) => {
      if (kind === 'saved') reportsStale = true;
      setStatus(kind, text);
    },
    {
      redraw: () => {
        updateChrome();
        schedule();
      },
      newResults: (waiting) => (resultsBanner.hidden = !waiting),
      excel: (state) => renderExcel(state),
    },
  );

  // ---------- the list

  function visibleGroups(): GroupView[] {
    const query = ui.query.trim().toLowerCase();
    const commentNo = /^#\s*(\d+)$/.exec(query)?.[1];
    const groups = model.view.groups.filter((g) => {
      if (ui.filter === 'deduct' && !g.deducted) return false;
      if (ui.filter === 'review' && !g.needsReview) return false;
      if (ui.filter === 'ai' && !g.aiPending) return false;
      if (ui.filter === 'edited' && !g.edited) return false;
      if (ui.filter === 'checked' && !g.checked) return false;
      if (ui.filter === 'unchecked' && g.checked) return false;
      if (!query) return true;
      if (commentNo) return g.r.flags.some((f) => f.no === Number(commentNo));
      return g.haystack.includes(query);
    });
    const byName = (a: GroupView, b: GroupView) => a.name.localeCompare(b.name, 'he', { numeric: true });
    if (ui.sort === 'group') return groups.sort(byName);
    // Ungraded groups come first when looking for low grades, last otherwise.
    const sign = ui.sort === 'asc' ? 1 : -1;
    return groups.sort((a, b) => sign * ((a.grade ?? -1) - (b.grade ?? -1)) || byName(a, b));
  }

  function renderList(): void {
    const groups = visibleGroups();
    const total = model.view.groups.length;
    count.textContent = groups.length === total ? `${total} קבוצות` : `מוצגות ${groups.length} מתוך ${total} קבוצות`;
    itemNodes.clear();
    const nodes = groups.map((g, i) => {
      const node = groupItem(g, i);
      itemNodes.set(g.name, node);
      return node;
    });
    const fresh = el('div', { class: 'list', id: 'list' }, nodes.length ? nodes : el('div', { class: 'empty' }, 'אין קבוצות שמתאימות לחיפוש.'));
    swap(list, fresh);
    list = fresh;
    renderStats();
  }

  function renderItem(name: string): void {
    const old = itemNodes.get(name);
    const g = model.view.byName.get(name);
    if (!old || !g || !old.isConnected) return renderList();
    const next = groupItem(g, Number(old.dataset.index));
    itemNodes.set(name, next);
    swap(old, next);
    renderStats();
  }

  function renderStats(): void {
    const groups = model.view.groups;
    const graded = groups.filter((g) => g.grade !== undefined);
    const average = graded.length ? (graded.reduce((sum, g) => sum + g.grade!, 0) / graded.length).toFixed(1) : '–';
    const stat = (value: string | number, label: string) => el('div', { class: 'stat' }, el('b', { class: 'num' }, String(value)), el('span', {}, label));
    stats.replaceChildren(
      stat(groups.length, 'קבוצות'),
      stat(
        groups.reduce((sum, g) => sum + (g.students.length || 1), 0),
        'סטודנטים',
      ),
      stat(average, 'ציון ממוצע'),
      stat(groups.filter((g) => g.needsReview).length, REVIEW),
      stat(groups.reduce((sum, g) => sum + g.aiPending, 0), 'הצעות AI ממתינות'),
      stat(groups.filter((g) => g.edited).length, 'נערכו ידנית'),
      stat(`${groups.filter((g) => g.checked).length}/${groups.length}`, 'נבדקו'),
    );
  }

  function groupItem(g: GroupView, index: number): HTMLElement {
    const open = ui.openName === g.name;
    const panelId = `panel-${index}`;
    const comments = g.r.flags.length;
    const head = el(
      'button',
      { class: 'head', type: 'button', 'aria-expanded': String(open), 'aria-controls': panelId, 'data-k': 'head' },
      el(
        'span',
        { class: 'who' },
        el(
          'span',
          { class: 'name' },
          el('span', { dir: 'auto' }, g.name),
          g.checked ? el('span', { class: 'tag done' }, 'נבדק') : null,
          g.needsReview ? el('span', { class: 'tag' }, REVIEW) : null,
          g.stale ? el('span', { class: 'tag', 'data-k': 'stale', title: MEMBERS_CHANGED }, 'נדרשת בדיקה מחדש') : null,
          g.edited ? el('span', { class: 'tag edit' }, 'נערך') : null,
        ),
        g.students.length ? el('span', { class: 'ids num' }, g.students.join(' · ')) : null,
        g.idNumbers.length ? el('span', { class: 'ids num', 'data-k': 'id-numbers' }, `ת״ז ${g.idNumbers.join(' · ')}`) : null,
      ),
      el('span', { class: 'brief' }, comments ? plural(comments, 'הערה אחת', 'הערות') : 'ללא הערות', g.deducted ? ' · ' : null, g.deducted ? num(`−${fmt(g.deducted)}`, 'minus') : null),
      el('span', { class: 'end' }, num(g.grade === undefined ? '–' : fmt(g.grade), `grade ${gradeClass(g.grade)} ${g.r.manualGrade !== undefined ? 'manual' : ''}`), icon('chevron', 'chev')),
    );

    // The body is built only for open rows: closed rows stay cheap.
    const inner = el('div', { class: 'inner' }, open ? groupBody(g, bodyDeps) : null);
    inner.inert = !open;
    const check = el(
      'button',
      {
        class: 'check',
        type: 'button',
        'data-k': 'check',
        'aria-pressed': String(g.checked),
        title: g.checked ? 'ביטול הסימון "נבדק"' : 'סימון כנבדק',
        'aria-label': `${g.name}: נבדק`,
        onclick: () => after(ops.setChecked(g.name, !g.checked), g.name),
      },
      el('span', { class: 'box' }, icon('check')),
    );
    const item = el(
      'div',
      { class: `item ${open ? 'open' : ''} ${g.checked ? 'checked' : ''}`, 'data-index': String(index) },
      el('div', { class: 'item-head' }, check, head),
      el('div', { class: 'panel', id: panelId, role: 'region', 'aria-label': `הערות של ${g.name}` }, inner),
    );
    head.addEventListener('click', () => setOpen(ui.openName === g.name ? null : g.name));
    return item;
  }

  /** Opens one row (closing the one that was open), or closes all with null. The address follows, for a reload or a link. */
  function setOpen(name: string | null): void {
    const previous = ui.openName;
    ui.openName = name;
    for (const [n, on] of [
      [previous, false],
      [name, true],
    ] as const) {
      const node = n ? itemNodes.get(n) : undefined;
      if (!n || !node?.isConnected) continue;
      const inner = node.querySelector<HTMLElement>('.inner')!;
      const g = model.view.byName.get(n);
      if (on && !inner.firstChild && g) inner.append(groupBody(g, bodyDeps));
      node.classList.toggle('open', on);
      node.querySelector('.head')!.setAttribute('aria-expanded', String(on));
      inner.inert = !on;
    }
    const hash = `#/ex/${encodeURIComponent(exercise)}/grades${name ? `/${encodeURIComponent(name)}` : ''}`;
    if (location.hash !== hash) history.replaceState(history.state, '', hash);
    if (name) announceFocus(exercise, name);
    // Closing a row above moves the opened one up: keep its header on screen, below the app's sticky top bar.
    const head = name ? itemNodes.get(name)?.querySelector('.head') : undefined;
    if (head) {
      setTimeout(() => {
        if (disposed || !head.isConnected) return;
        const bar = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0;
        const top = head.getBoundingClientRect().top;
        if (top < bar || top > innerHeight - 80) {
          window.scrollBy({ top: top - bar - 8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        }
      }, 260);
    }
  }

  /** Marks a group as checked and opens the next visible group that isn't. */
  function checkAndNext(name: string): void {
    const order = visibleGroups().map((g) => g.name);
    const at = order.indexOf(name);
    const next = [...order.slice(at + 1), ...order.slice(0, at)].find((n) => n !== name && !model.view.byName.get(n)?.checked);
    after(ops.setChecked(name, true), name);
    scheduleRender(() => {
      if (disposed) return;
      if (ui.view === 'doc') {
        if (next) doc.show(next);
      } else setOpen(next ?? null);
    });
  }

  // ---------- a group's body (group-body.ts)

  /** One panel per submission, kept while the group is redrawn: it stays open, with what it loaded. */
  function panelFor(g: GroupView): HTMLElement {
    let panel = panels.get(g.r.id);
    if (!panel) panels.set(g.r.id, (panel = submissionPanel(exercise, g.r.id)));
    return panel;
  }

  const bodyDeps: GroupBodyDeps = { model, ops, after, pool, checkAndNext, panelFor, openDoc: (name) => setView('doc', name) };

  // ---------- the document view (doc/view.ts): one group's pages and its panel; the list stays, hidden

  const doc = createDocView({
    model,
    ops,
    after,
    pool,
    checkAndNext,
    panelFor,
    exercise,
    order: () => visibleGroups().map((g) => g.name),
    flush: () => sync.flush(),
    close: () => setView('list'),
    shown: (n) => announceFocus(exercise, n),
  });
  listArea.after(doc.element);
  // The tablet app follows the PC's group (gui/client/focus.ts): shown in this tab, unless it is another exercise's,
  // and never while a field is being typed in.
  followTarget((f) => {
    if (f.exercise !== exercise) return false;
    if (ui.view === 'doc') return doc.follow(f.group);
    if (typingIn(listArea)) return 'later';
    setView('doc', f.group);
    return true;
  });

  /** Switches between the list and the document view (of `name`, else the open row's group, else the first one listed). */
  function setView(view: 'list' | 'doc', name?: string): void {
    const target = name ?? (ui.view === 'doc' ? doc.current() : ui.openName) ?? visibleGroups()[0]?.name;
    if (view === 'doc' && !target) return;
    ui.view = view;
    listArea.hidden = view === 'doc';
    doc.element.hidden = view !== 'doc';
    root.closest('main')?.classList.toggle('doc-mode', view === 'doc');
    viewToggle.textContent = view === 'doc' ? 'רשימת הקבוצות' : 'בדיקה על הקובץ';
    if (view === 'doc') {
      doc.show(target!);
      return;
    }
    // The list is not part of the full-screen document view.
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    renderList();
    ui.openName = null;
    setOpen(target ?? null);
  }

  function setFilter(filter: Filter): void {
    ui.filter = filter;
    for (const chip of chips.querySelectorAll<HTMLElement>('[data-filter]')) chip.setAttribute('aria-pressed', String(chip.dataset.filter === filter));
  }

  // ---------- downloads: the edits are saved first, and grades.xlsx is rebuilt when a save is newer

  async function download(event: MouseEvent, link: HTMLAnchorElement): Promise<void> {
    if (!sync.pending() && !reportsStale) return; // the file is up to date: the link downloads it
    event.preventDefault();
    await sync.flush();
    if (reportsStale) {
      try {
        await api('POST', `${apiBase}/rebuild`, {});
      } catch {
        /* busy: the file as it is now */
      }
    }
    const a = el('a', { href: link.href, download: link.getAttribute('download') ?? '' });
    document.body.append(a);
    a.click();
    a.remove();
  }

  // ---------- grades.xlsx changed in Excel

  const groupChange = (c: SheetGroupChange) =>
    [
      c.removed.length ? `${c.removed.length === 1 ? 'הוסרה הערה' : 'הוסרו הערות'} ${c.removed.join(', ')}` : '',
      c.added.length ? `${c.added.length === 1 ? 'נוספה הערה' : 'נוספו הערות'} ${c.added.join(', ')}` : '',
      c.grade !== undefined ? `ציון ${fmt(c.grade)}` : '',
      c.clearGrade ? 'הציון לפי ההורדות' : '',
    ]
      .filter(Boolean)
      .join(' · ');
  const commentChange = (c: SheetCommentChange) =>
    [c.added ? 'הערה חדשה' : '', c.text !== undefined ? `${c.added ? '' : 'נוסח חדש: '}"${c.text}"` : '', c.points !== undefined ? `הורדה ${fmt(c.points)}` : '']
      .filter(Boolean)
      .join(' · ');

  /** A sheet's changes (grades.xlsx in Excel, or the online sheet) as a title, a list and the buttons. */
  const changesParts = (title: string, c: SheetChanges, buttons: HTMLElement[]): HTMLElement[] => [
    el('strong', {}, title),
    el(
      'ul',
      { class: 'excel-list' },
      c.groups.map((g) => el('li', { 'data-group': g.name }, el('b', { dir: 'auto' }, g.name), `: ${groupChange(g)}`)),
      c.comments.map((cm) => el('li', {}, `הערה ${cm.no}: ${commentChange(cm)}`)),
      c.warnings.map((w) => el('li', { class: 'excel-warning' }, w)),
    ),
    el('div', { class: 'actions' }, buttons),
  ];

  function renderExcel(state: ExcelState): void {
    const parts: HTMLElement[] = [];
    if (state.open) parts.push(el('p', { class: 'excel-open' }, 'grades.xlsx פתוח ב-Excel – סגרו אותו כדי לעדכן'));
    const c = state.changes;
    if (c) {
      const buttons: HTMLButtonElement[] = [];
      // Both write grades.xlsx: not while Excel has it open (the note above says to close it; closing it reloads this).
      const busy = (on: boolean, active?: HTMLButtonElement) => {
        buttons.forEach((b) => (b.disabled = on || state.open));
        if (active) setBusy(active, on);
      };
      const importChanges = async (button: HTMLButtonElement) => {
        busy(true, button);
        try {
          const applied = await sync.fromServer(() => api('POST', `${apiBase}/excel-import`), 'השינויים מ-Excel יובאו');
          if (!applied) toast('השינויים מ-Excel יובאו');
        } catch (error) {
          toast(messageOf(error, 'הייבוא נכשל'));
        } finally {
          busy(false, button);
        }
      };
      const discard = async (button: HTMLButtonElement) => {
        if (!confirm('לכתוב את grades.xlsx מחדש מהציונים שכאן? השינויים שנעשו בו ב-Excel יימחקו.')) return;
        busy(true, button);
        try {
          await sync.fromServer(() => api('POST', `${apiBase}/rebuild`, { overwriteExcel: true }), 'השינויים מ-Excel יובאו');
          toast('grades.xlsx נכתב מחדש');
        } catch (error) {
          toast(messageOf(error, 'הכתיבה נכשלה'));
        } finally {
          busy(false, button);
        }
      };
      if (c.groups.length || c.comments.length) {
        buttons.push(el('button', { class: 'btn small primary', type: 'button', 'data-k': 'excel-import', onclick: (e: MouseEvent) => void importChanges(e.currentTarget as HTMLButtonElement) }, 'ייבוא השינויים'));
      }
      buttons.push(el('button', { class: 'btn small danger', type: 'button', 'data-k': 'excel-discard', onclick: (e: MouseEvent) => void discard(e.currentTarget as HTMLButtonElement) }, 'ביטול השינויים ב-Excel'));
      busy(false);
      parts.push(...changesParts('בקובץ grades.xlsx יש שינויים שנעשו ב-Excel', c, buttons));
    }
    excelBox.replaceChildren(...parts);
    excelBox.hidden = !parts.length;
  }

  // ---------- events, keys, first render

  search.addEventListener('input', () => {
    ui.query = search.value;
    renderList();
  });
  sortSelect.addEventListener('change', () => {
    ui.sort = sortSelect.value as Sort;
    renderList();
  });
  chips.addEventListener('click', (event) => {
    const chip = (event.target as Element).closest<HTMLElement>('[data-filter]');
    if (!chip) return;
    setFilter(chip.dataset.filter as Filter);
    renderList();
  });

  const onKey = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    // By the physical key too, so the shortcuts work with a Hebrew layout.
    const key = e.code.startsWith('Key') ? e.code.slice(3).toLowerCase() : e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      void sync.flush();
      return;
    }
    // In a text field the browser's own undo applies.
    if ((e.target as Element | null)?.closest?.('input, textarea')) return;
    if (key === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
    } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
      e.preventDefault();
      redo();
    }
  };
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (sync.pending()) e.preventDefault();
  };
  window.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', onBeforeUnload);

  updateChrome();
  renderExcel(body.excel);
  renderList();
  if (openGroup && model.view.byName.has(openGroup)) {
    if (initialView === 'doc') setView('doc', openGroup);
    else setOpen(openGroup);
  }

  return {
    onChanged(what, id) {
      if (what === 'marks') {
        if (id) doc.onMarksChanged(id);
      } else if (what === 'edits') sync.onRemoteEdits();
      else if (what === 'results') sync.onNewResults();
      else if (what === 'excel') void sync.reload(); // grades.xlsx opened or closed in Excel: the banner
    },
    onRebuild(e) {
      if (e.state === 'pending') {
        reportsStale = true;
        return;
      }
      reportsStale = false;
      if (e.state === 'done') {
        if (statusKind === 'saved') setStatus('saved', 'נשמר · הדוחות עודכנו');
        if (!excelBox.hidden) void sync.reload();
      } else if (e.state === 'blocked') {
        if (statusKind !== 'saving') setStatus('warn', `נשמר · ${e.message ?? 'grades.xlsx לא עודכן'}`);
        void sync.reload(); // the Excel banner
      } else if (statusKind !== 'saving') setStatus('error', `הדוחות לא עודכנו: ${e.message ?? 'שגיאה'}`);
    },
    reload: () => void sync.reload(),
    dispose() {
      disposed = true;
      followTarget(undefined);
      doc.dispose();
      root.closest('main')?.classList.remove('doc-mode');
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onBeforeUnload);
      if (pool.dialog.open) pool.close();
      sync.dispose();
    },
  };
}
