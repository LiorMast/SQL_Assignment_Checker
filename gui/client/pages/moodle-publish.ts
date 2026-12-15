/**
 * The Moodle tab's "פרסום למודל" panel. A preview (only reads Moodle) lists each group with all its members, what
 * Moodle has now and what they would get. Then the groups the grader keeps checked are published, after a confirm.
 * Both run as jobs (`npm run publish`, grader/moodle/publish.ts); no student is notified.
 */
import type { JobSummary } from '../../events';
import type { Mode, Plan, PlanGroup, PublishLog } from '../../../grader/moodle/publish';
import { api, ApiError } from '../api';
import { el, fmt, toast } from '../dom';
import { onEvent } from '../events';

const MODES: { mode: Mode; label: string }[] = [
  { mode: 'grade', label: 'ציון בלבד' },
  { mode: 'comments', label: 'ציון והערות' },
  { mode: 'pdf', label: 'ציון וקובץ PDF מסומן' },
];
const modeLabel = (mode: Mode) => MODES.find((m) => m.mode === mode)!.label;

const STATUS: Record<PlanGroup['status'], string> = { ready: 'לפרסום', unchanged: 'כבר במודל', held: 'מעוכב', skipped: 'לא נבדק' };

const INTRO =
  'שומר במודל את ציוני הקבוצות שנבדקו: כל חבר בקבוצה מקבל את הציון, בקורס שלו. ללא הודעה לסטודנטים. ' +
  'קודם תצוגה מקדימה (קריאה בלבד ממודל), ואז פרסום של הקבוצות המסומנות. קבוצה ששותף בה לא זוהה מעוכבת: יש לתקן את חברי הקבוצה בלשונית הציונים.';

function memberLines(g: PlanGroup): HTMLElement[] {
  return g.students.map((s) =>
    el('div', { dir: 'auto' }, s.name, s.dept ? el('span', { class: 'sub' }, ` · ${s.dept}`) : null, s.moodle ? el('span', { class: 'sub' }, ` · במודל: ${s.moodle.grade || '—'}`) : null),
  );
}

function groupRow(g: PlanGroup, chosen: Set<string>, onToggle: () => void): HTMLElement {
  const selectable = g.status === 'ready' || g.status === 'unchanged';
  const box = selectable
    ? el('input', {
        type: 'checkbox',
        'aria-label': `פרסום הקבוצה ${g.id}`,
        checked: chosen.has(g.id),
        onchange: (e: Event) => {
          if ((e.target as HTMLInputElement).checked) chosen.add(g.id);
          else chosen.delete(g.id);
          onToggle();
        },
      })
    : null;
  return el(
    'tr',
    { 'data-k': 'publish-group', 'data-id': g.id, 'data-status': g.status, class: g.status === 'held' ? 'row-warn' : '' },
    el('td', {}, box),
    el('td', { class: 'num' }, g.id),
    el('td', {}, memberLines(g)),
    el('td', { class: 'num' }, g.grade === undefined ? '' : fmt(g.grade)),
    el('td', {}, STATUS[g.status], g.reasons.map((r) => el('div', { class: 'reason', dir: 'auto' }, r))),
  );
}

function resultList(log: PublishLog): HTMLElement {
  return el(
    'section',
    { 'data-k': 'publish-result' },
    el('h3', {}, 'תוצאת הפרסום'),
    log.messages.map((m) => el('p', { class: 'sub', dir: 'auto' }, `מודל: ${m}`)),
    el(
      'ul',
      {},
      log.groups.map((g) =>
        el(
          'li',
          { 'data-id': g.id, 'data-ok': String(g.ok), class: g.ok ? '' : 'error' },
          `${g.ok ? '✓' : '✗ לא הושלם:'} ${g.id} – ${g.students.map((s) => s.name).join(', ')}`,
          g.students.filter((s) => !s.ok).map((s) => el('div', { class: 'reason', dir: 'auto' }, `${s.name}: ${s.problem}`)),
        ),
      ),
    ),
  );
}

export function publishPanel(ex: string): { node: HTMLElement; dispose(): void } {
  const node = el('section', { class: 'card publish-panel', 'data-k': 'publish' });
  let plan: Plan | null = null;
  let log: PublishLog | null = null;
  let mode: Mode = 'comments';
  let job: JobSummary | undefined;
  /** The end of a failed job's output: why the preview or the publish stopped. */
  let failure: string[] = [];
  const chosen = new Set<string>();

  const load = async () => {
    try {
      const data = await api<{ plan: Plan | null; log: PublishLog | null }>('GET', `/api/exercises/${encodeURIComponent(ex)}/moodle/plan`);
      if (data.plan && data.plan.id !== plan?.id) {
        mode = data.plan.mode;
        chosen.clear();
        for (const g of data.plan.groups) if (g.status === 'ready') chosen.add(g.id);
      }
      plan = data.plan;
      log = data.log;
    } catch (error) {
      failure = [error instanceof ApiError ? error.message : 'טעינת תוכנית הפרסום נכשלה'];
    }
    draw();
  };

  const run = async (options: object) => {
    try {
      job = await api<JobSummary>('POST', '/api/jobs', { kind: 'publish', exercise: ex, options });
      failure = [];
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'ההפעלה נכשלה');
    }
    draw();
  };

  const publish = () => {
    if (!plan) return;
    const groups = plan.groups.filter((g) => chosen.has(g.id));
    const students = groups.reduce((n, g) => n + g.students.length, 0);
    if (!confirm(`לפרסם למודל ${groups.length} קבוצות (${students} סטודנטים): ${modeLabel(plan.mode)}?\nללא הודעה לסטודנטים.`)) return;
    void run({ planId: plan.id, groups: groups.map((g) => g.id) });
  };

  function draw(): void {
    const running = job?.status === 'running';
    const groups = plan?.groups.filter((g) => chosen.has(g.id)) ?? [];
    const spent = !!log;
    const parts = [
      el('h2', {}, 'פרסום למודל'),
      el('p', { class: 'sub' }, INTRO),
      el(
        'div',
        { class: 'opts', role: 'radiogroup', 'aria-label': 'מה לפרסם' },
        MODES.map((m) =>
          el('label', { class: 'opt' }, el('input', { type: 'radio', name: 'publish-mode', value: m.mode, checked: m.mode === mode, onchange: () => (mode = m.mode) }), m.label),
        ),
      ),
      el(
        'div',
        { class: 'actions' },
        el('button', { class: 'btn small', type: 'button', 'data-k': 'publish-preview', disabled: running, onclick: () => void run({ mode }) }, 'תצוגה מקדימה'),
        el(
          'button',
          { class: 'btn primary small', type: 'button', 'data-k': 'publish-confirm', disabled: running || !plan || spent || !groups.length, onclick: publish },
          `פרסום (${groups.length})`,
        ),
        running ? el('span', { class: 'job-status running', role: 'status' }, 'רץ…') : null,
      ),
      failure.length ? el('pre', { class: 'job-log', dir: 'ltr', 'data-k': 'publish-failure' }, failure.join('\n')) : null,
      plan
        ? el(
            'div',
            {},
            el('p', { class: 'sub' }, `תצוגה מקדימה ${plan.id} · ${modeLabel(plan.mode)} · ${new Date(plan.created).toLocaleString('he-IL')}`, spent ? ' · פורסמה: לפרסום נוסף יש להריץ תצוגה מקדימה מחדש' : ''),
            el(
              'table',
              { class: 'table publish-table' },
              el('thead', {}, el('tr', {}, ['', 'הגשה', 'חברי הקבוצה', 'ציון', 'מצב'].map((h) => el('th', {}, h)))),
              el('tbody', {}, plan.groups.map((g) => groupRow(g, chosen, draw))),
            ),
          )
        : null,
      log ? resultList(log) : null,
    ];
    node.replaceChildren(...parts.filter((p): p is HTMLElement => !!p));
  }

  const offJob = onEvent('job', ({ job: incoming }) => {
    if (incoming.id !== job?.id) return;
    job = incoming;
    if (incoming.status !== 'running') {
      void load();
      if (incoming.status === 'failed')
        void api<{ lines: string[] }>('GET', `/api/jobs/${encodeURIComponent(incoming.id)}`).then(
          (full) => {
            failure = full.lines.slice(-12);
            draw();
          },
          () => undefined,
        );
    }
    draw();
  });
  draw();
  void load();
  return { node, dispose: offJob };
}
