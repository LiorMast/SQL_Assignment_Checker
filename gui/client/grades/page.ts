// The exercise's grades tab (ported from the standalone grades viewer): every group with its comments, the AI's suggestions,
// the submission panel, hand edits, the comments table, undo/redo, check-and-next and copying the feedback. The data comes from the server; each
// change is saved by GradesSync about 800 ms later and the server rebuilds the reports.
import type { SheetChanges, SheetCommentChange, SheetGroupChange } from '../../../grader/sheet-changes';
import { feedbackText } from '../../../grader/grade';
import { MEMBERS_CHANGED } from '../../../grader/moodle/result-members';
import type { GuiEvent } from '../../events';
import { api, ApiError } from '../api';
import { copyText, el, fmt, icon, loading as loadingLine, num, numberValue, plural, scheduleRender, setBusy, swap, toast, type Child } from '../dom';
import { onEvent } from '../events';
import { GradesModel, type GroupView } from './model';
import { createPool } from './pool';
import { submissionPanel } from './submission-panel';
import { suggestionsSection } from './suggestions';
import { GradesSync, type ExcelState, type GradesResponse, type SyncStatus } from './sync';

const REVIEW = 'לבדיקה ידנית';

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
  onChanged(what: Extract<GuiEvent, { type: 'changed' }>['what']): void;
  onRebuild(e: Extract<GuiEvent, { type: 'rebuild' }>): void;
  reload(): void;
  dispose(): void;
}

/**
 * Renders the grades tab of `exercise` into `root`; `openGroup` (the deep link #/ex/<ex>/grades/<group>)
 * opens that group. Returns the cleanup: it removes every listener and saves a change still waiting.
 */
export function renderGradesTab(root: HTMLElement, exercise: string, openGroup?: string): () => void {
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
        tab = mountTab(root, exercise, body, openGroup);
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

function mountTab(root: HTMLElement, exercise: string, body: GradesResponse, openGroup?: string): MountedTab {
  const model = new GradesModel(body.base, body.edits);
  const ops = model.ops;
  const apiBase = `/api/exercises/${encodeURIComponent(exercise)}`;
  const ui = { query: '', sort: 'group' as Sort, filter: 'all' as Filter, openName: null as string | null };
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
        el('button', { class: 'btn', type: 'button', id: 'open-pool', onclick: () => pool.open() }, 'טבלת הערות'),
        gradesLink,
      ),
    ),
    status,
    resultsBanner,
    excelBox,
    stats,
    el('div', { class: 'tools' }, search, sortSelect, chips),
    el('div', { class: 'meta' }, count),
    list,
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
    if (all) renderList();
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
    const inner = el('div', { class: 'inner' }, open ? groupBody(g) : null);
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
      if (on && !inner.firstChild && g) inner.append(groupBody(g));
      node.classList.toggle('open', on);
      node.querySelector('.head')!.setAttribute('aria-expanded', String(on));
      inner.inert = !on;
    }
    const hash = `#/ex/${encodeURIComponent(exercise)}/grades${name ? `/${encodeURIComponent(name)}` : ''}`;
    if (location.hash !== hash) history.replaceState(history.state, '', hash);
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
      if (!disposed) setOpen(next ?? null);
    });
  }

  // ---------- a group's body

  function groupBody(g: GroupView): HTMLElement {
    const body = el('div', { class: 'body' }, panelFor(g));
    const reviewBox = reviewSection(g);
    if (reviewBox) body.append(reviewBox);
    const suggestions = suggestionsSection(g, ops, after);
    if (suggestions) body.append(suggestions);

    const rows = [...g.r.flags.map((f) => flagRow(g, f)), ...g.removed.map((f) => removedRow(g, f))];
    if (rows.length) body.append(el('ul', { class: 'flags' }, rows));
    else if (g.r.graded) body.append(el('p', { class: 'clean' }, 'לא נמצאו הערות.'));

    body.append(adder(g), gradeLine(g));
    body.append(
      el(
        'div',
        { class: 'group-actions' },
        g.checked
          ? null
          : el('button', { class: 'btn small primary', type: 'button', 'data-k': 'check-next', onclick: () => checkAndNext(g.name) }, icon('check'), 'סימון כנבדק ומעבר לקבוצה הבאה'),
        el('button', { class: 'btn small ghost', type: 'button', 'data-k': 'copy', onclick: () => void copyFeedback(g) }, icon('copy'), 'העתקת משוב לסטודנט'),
        g.edited
          ? el('button', { class: 'btn small ghost danger', type: 'button', 'data-k': 'reset', onclick: () => after(ops.resetGroup(g.name), g.name) }, icon('reset'), 'שחזור לבדיקה האוטומטית')
          : null,
      ),
    );
    return body;
  }

  /** One panel per submission, kept while the group is redrawn: it stays open, with what it loaded. */
  function panelFor(g: GroupView): HTMLElement {
    let panel = panels.get(g.r.id);
    if (!panel) panels.set(g.r.id, (panel = submissionPanel(exercise, g.r.id)));
    return panel;
  }

  function reviewSection(g: GroupView): HTMLElement {
    const automatic = g.auto.review;
    const dismissed = g.ge?.dismissed ?? [];
    const notes = g.ge?.notes ?? [];
    const open = automatic.filter((r) => !dismissed.includes(r));
    const ungraded = !g.r.graded;
    if (!automatic.length && !notes.length && !ungraded && !g.stale) {
      return el('details', { class: 'reviews quiet' }, el('summary', {}, 'הוספת הערה לבודק'), noteRow(g));
    }
    return el(
      'div',
      { class: 'reviews' },
      el('strong', {}, ungraded ? 'לא נוצר ציון אוטומטי' : open.length || notes.length || g.stale ? REVIEW : 'הבדיקה הידנית הושלמה'),
      el(
        'ul',
        {},
        // Derived, so it can't be marked as handled: it goes away when a grade run makes the result agree with the members.
        g.stale ? el('li', {}, el('span', { dir: 'auto' }, MEMBERS_CHANGED)) : null,
        automatic.map((reason, i) => {
          const done = dismissed.includes(reason);
          return el(
            'li',
            { class: done ? 'done' : '' },
            el('span', { dir: 'auto' }, reason),
            el('button', { class: 'btn small', type: 'button', 'data-k': `rv-${i}`, onclick: () => after(ops.dismiss(g.name, reason, !done), g.name) }, done ? 'החזרה' : [icon('check'), 'טופל']),
          );
        }),
        notes.map((note, i) =>
          el(
            'li',
            {},
            el('span', { dir: 'auto' }, el('span', { class: 'note-tag' }, 'הערת בודק:'), note),
            el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'מחיקת ההערה', 'data-k': `note-${i}`, onclick: () => after(ops.removeNote(g.name, i), g.name) }, icon('x')),
          ),
        ),
      ),
      noteRow(g),
      el(
        'div',
        { class: 'review-actions' },
        ungraded ? el('button', { class: 'btn small', type: 'button', 'data-k': 'graded', onclick: () => after(ops.setGraded(g.name), g.name) }, 'קביעת ציון לפי ההערות') : null,
        open.length + notes.length > 1 || (open.length && notes.length)
          ? el('button', { class: 'btn small', type: 'button', 'data-k': 'all-done', onclick: () => after(ops.dismissAll(g.name), g.name) }, icon('check'), 'סימון הכול כנבדק')
          : null,
      ),
    );
  }

  function noteRow(g: GroupView): HTMLElement {
    const input = el('input', { class: 'field', 'data-k': 'note', 'data-keep': true, placeholder: 'הערה לבודק (לא מופיעה במשוב לסטודנט)', 'aria-label': 'הערה לבודק' });
    const add = () => {
      const note = input.value.trim();
      if (!note) return;
      input.value = '';
      after(ops.addNote(g.name, note), g.name);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        add();
      }
    });
    return el('div', { class: 'note-row' }, input, el('button', { class: 'btn small', type: 'button', onclick: add }, 'הוספה'));
  }

  function flagRow(g: GroupView, f: GroupView['r']['flags'][number]): HTMLElement {
    const auto = g.autoFlags.find((a) => a.no === f.no);
    const fromAi = g.suggestions.some((x) => x.no === f.no && x.status === 'accepted');
    const own = g.ge?.flags?.[f.no];
    const comment = model.view.comments.find((c) => c.no === f.no);
    const changed = !auto || own?.points !== undefined || own?.detail !== undefined;
    const points = el('input', { type: 'number', min: '0', step: 'any', class: 'num', value: fmt(f.points), 'data-k': `pts-${f.no}`, 'aria-label': `הורדה בהערה ${f.no}` });
    points.addEventListener('change', () => {
      const value = numberValue(points);
      if (value === undefined || Number.isNaN(value)) {
        points.value = fmt(f.points);
        return;
      }
      after(ops.setPoints(g.name, f.no, value), g.name);
    });
    const detail = el('textarea', { class: 'detail', rows: '1', 'data-k': `detail-${f.no}`, placeholder: 'פירוט (לא חובה)', 'aria-label': `פירוט להערה ${f.no}`, value: f.detail ?? '' });
    detail.addEventListener('change', () => after(ops.setDetail(g.name, f.no, detail.value.trim()), g.name));
    detail.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        detail.blur();
      }
    });
    const marks: Child[] = [];
    if (!auto) marks.push('נוספה ידנית');
    if (fromAi) marks.push('מהצעת AI');
    if (auto && own?.points !== undefined && own.points !== auto.points) marks.push(['במקור ', num(`−${fmt(auto.points)}`)]);
    if (comment?.perUnit && comment.points) marks.push(`${fmt(comment.points)} לכל פריט${comment.max !== undefined ? `, עד ${fmt(comment.max)}` : ''}`);
    return el(
      'li',
      { class: `flag ${f.points ? '' : 'note'} ${changed ? 'changed' : ''}` },
      num(f.no, 'no'),
      el(
        'div',
        { class: 'text' },
        el('button', { class: 'ctext', type: 'button', title: 'עריכת ההערה בטבלת ההערות (לכל הקבוצות)', 'data-k': `ce-${f.no}`, onclick: () => pool.editComment(f.no) }, f.text, icon('pen', 'pen')),
        marks.map((m) => el('span', { class: 'mark' }, m)),
        detail,
      ),
      el('label', { class: 'pts-field' }, '−', points),
      el(
        'button',
        { class: 'icon-btn danger', type: 'button', title: 'הסרת ההערה', 'aria-label': `הסרת הערה ${f.no}`, 'data-k': `toggle-${f.no}`, onclick: () => after(ops.remove(g.name, f.no), g.name) },
        icon('trash'),
      ),
    );
  }

  function removedRow(g: GroupView, f: GroupView['removed'][number]): HTMLElement {
    return el(
      'li',
      { class: 'flag removed' },
      num(f.no, 'no'),
      el('div', { class: 'text' }, el('span', {}, model.view.comments.find((c) => c.no === f.no)?.text ?? f.text), el('span', { class: 'mark' }, 'הוסרה')),
      el('span', { class: 'gone num' }, `−${fmt(f.points)}`),
      el('button', { class: 'btn small', type: 'button', 'data-k': `toggle-${f.no}`, onclick: () => after(ops.restore(g.name, f.no), g.name) }, 'החזרה'),
    );
  }

  /** "Add a comment": search the comments table by number or text, or write a new comment. */
  function adder(g: GroupView): HTMLElement {
    type Option = { no: number; text: string; points: number; perUnit?: boolean } | { no?: undefined; text: string };
    const wrap = el('div', { class: 'adder' });
    const input = el('input', {
      class: 'field',
      'data-k': 'add',
      'data-keep': true,
      placeholder: '+ הוספת הערה: מספר או חיפוש בטקסט',
      'aria-label': 'הוספת הערה',
      role: 'combobox',
      'aria-expanded': 'false',
      autocomplete: 'off',
    });
    const options = el('ul', { class: 'options', role: 'listbox', hidden: true });
    let choices: Option[] = [];
    let active = 0;
    // A comment the AI suggested and the grader has not decided on is accepted from the suggestions, not added here.
    const have = new Set([...g.r.flags.map((f) => f.no), ...g.suggestions.filter((s) => s.status === 'pending').map((s) => s.no)]);

    const showNewForm = (text: string) => {
      const textInput = el('input', { class: 'field', value: text, required: true, 'data-k': 'new-text', 'aria-label': 'תוכן ההערה' });
      const pointsInput = el('input', { class: 'field num', type: 'number', min: '0', step: 'any', value: '1', required: true, 'data-k': 'new-pts', 'aria-label': 'הורדה' });
      const form = el(
        'form',
        { class: 'new-comment' },
        el('label', {}, 'הערה חדשה (תתווסף גם לטבלת ההערות)', textInput),
        el('label', {}, 'הורדה', pointsInput),
        el('button', { class: 'btn primary small', type: 'submit' }, 'הוספה'),
        el('button', { class: 'btn small ghost', type: 'button', onclick: () => form.replaceWith(wrap) }, 'ביטול'),
      );
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const value = numberValue(pointsInput);
        if (!textInput.value.trim() || value === undefined || Number.isNaN(value)) return;
        after(ops.addNew(g.name, textInput.value.trim(), value));
      });
      wrap.replaceWith(form);
      textInput.focus();
      textInput.select();
    };
    const choose = (option: Option | undefined) => {
      if (!option) return;
      if (option.no === undefined) return showNewForm(option.text);
      input.value = '';
      after(ops.add(g.name, option.no), g.name);
    };
    const show = () => {
      const q = input.value.trim().toLowerCase();
      if (!q) {
        options.hidden = true;
        input.setAttribute('aria-expanded', 'false');
        return;
      }
      const exact = /^#?\d+$/.test(q) ? Number(q.replace('#', '')) : null;
      choices = model.view.comments
        .filter((c) => !have.has(c.no) && (exact !== null ? String(c.no).startsWith(String(exact)) : c.text.toLowerCase().includes(q)))
        .sort((a, b) => (exact !== null ? (a.no === exact ? -1 : b.no === exact ? 1 : a.no - b.no) : a.no - b.no))
        .slice(0, 12);
      if (exact === null) choices.push({ text: input.value.trim() });
      active = 0;
      options.replaceChildren(
        ...choices.map((o, i) =>
          el(
            'li',
            { role: 'option' },
            el(
              'button',
              { type: 'button', tabindex: '-1', class: `${o.no === undefined ? 'o-new' : ''} ${i === active ? 'active' : ''}`.trim(), onmousedown: (e: Event) => e.preventDefault(), onclick: () => choose(o) },
              o.no === undefined
                ? `+ הערה חדשה: "${o.text}"`
                : [el('span', { class: 'o-no num' }, String(o.no)), el('span', {}, o.text), el('span', { class: 'o-pts num' }, o.perUnit ? `${fmt(o.points)} לפריט` : `−${fmt(o.points)}`)],
            ),
          ),
        ),
      );
      if (!choices.length) options.append(el('li', { class: 'o-none' }, 'אין הערה כזו (או שהיא כבר קיימת בקבוצה)'));
      options.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };
    const highlight = (i: number) => {
      active = (i + choices.length) % choices.length;
      const buttons = [...options.querySelectorAll('button')];
      buttons.forEach((b, j) => b.classList.toggle('active', j === active));
      buttons[active]?.scrollIntoView({ block: 'nearest' });
    };
    input.addEventListener('input', show);
    input.addEventListener('focus', show);
    input.addEventListener('blur', () => {
      options.hidden = true;
      input.setAttribute('aria-expanded', 'false');
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && choices.length) {
        e.preventDefault();
        highlight(active + 1);
      } else if (e.key === 'ArrowUp' && choices.length) {
        e.preventDefault();
        highlight(active - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!options.hidden) choose(choices[active]);
      } else if (e.key === 'Escape') {
        input.value = '';
        show();
      }
    });
    wrap.append(input, options);
    return wrap;
  }

  function gradeLine(g: GroupView): HTMLElement {
    const manual = g.r.manualGrade !== undefined;
    const { computed } = g;
    const input = el('input', {
      class: `field num ${manual ? 'manual' : ''}`.trim(),
      type: 'number',
      min: '0',
      max: '100',
      step: 'any',
      'data-k': 'grade',
      'aria-label': 'ציון',
      value: g.grade === undefined ? '' : fmt(g.grade),
      placeholder: g.r.graded ? fmt(computed) : '–',
    });
    input.addEventListener('change', () => {
      const value = numberValue(input, 100);
      if (Number.isNaN(value)) {
        input.value = g.grade === undefined ? '' : fmt(g.grade);
        return;
      }
      if (value === undefined) return after(ops.setGrade(g.name, undefined), g.name);
      // Typing the computed grade on a graded group means "follow the deductions".
      after(ops.setGrade(g.name, g.r.graded && !manual && value === computed ? undefined : value), g.name);
    });
    return el(
      'div',
      { class: 'total' },
      el('span', {}, 'סך ההורדות: ', el('b', {}, num(fmt(g.deducted)))),
      el(
        'span',
        { class: 'grade-edit' },
        el('span', { class: 'formula' }, manual ? el('span', { class: 'tag edit' }, 'ציון ידני') : g.r.graded ? num(`100 − ${fmt(g.deducted)} =`) : 'ציון:'),
        input,
        manual ? el('button', { class: 'btn small ghost', type: 'button', 'data-k': 'grade-auto', onclick: () => after(ops.setGrade(g.name, undefined), g.name) }, `חזרה לחישוב (${fmt(computed)})`) : null,
      ),
    );
  }

  /** Copies the student's feedback, as in feedback/<id>.txt. */
  async function copyFeedback(g: GroupView): Promise<void> {
    const text = feedbackText(model.base.meta.title, g.r);
    await copyText(text);
    toast(`המשוב של ${g.name} הועתק`);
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
  if (openGroup && model.view.byName.has(openGroup)) setOpen(openGroup);

  return {
    onChanged(what) {
      if (what === 'edits') sync.onRemoteEdits();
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
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onBeforeUnload);
      if (pool.dialog.open) pool.close();
      sync.dispose();
    },
  };
}
