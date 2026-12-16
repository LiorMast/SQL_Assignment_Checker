/**
 * The Moodle tab's "פרסום למודל" panel. A preview (only reads Moodle) lists each group with all its members, what
 * Moodle has now and what they would get. Then the groups the grader keeps checked are published, after a confirm, or
 * rehearsed first on the local Moodle mirror (a dry run, grader/moodle/dry-run.ts), whose report shows each member
 * before and after and every notification. All run as jobs (`npm run publish`); no student is notified.
 */
import type { MirrorLink } from '../../api/moodle';
import type { JobSummary } from '../../events';
import type { DryRun, RowValue } from '../../../grader/moodle/dry-run';
import type { GradingPage, Mode, Plan, PlanGroup, PublishLog } from '../../../grader/moodle/publish';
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
  'קודם תצוגה מקדימה (קריאה בלבד ממודל), ואז פרסום של הקבוצות המסומנות. קבוצה ששותף בה לא זוהה מעוכבת: יש לתקן את חברי הקבוצה בלשונית הציונים. ' +
  'הרצת ניסיון מעתיקה את רשימת הסטודנטים והציונים מהמודל האמיתי (בקריאה בלבד) אל המודל המקומי, מפרסמת שם את הקבוצות המסומנות, ומראה מה כל סטודנט קיבל והאם נשלחה הודעה.';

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

/** A link per course to the assignment's grading page. `base` (the local mirror's address for this device) replaces the link's origin. */
function pageLinks(pages: GradingPage[], label: string, base?: string): HTMLElement {
  const href = (url: string) => {
    if (!base) return url;
    const u = new URL(url);
    return `${base}${u.pathname}${u.search}`;
  };
  return el('p', { class: 'sub links', 'data-k': 'moodle-links' }, pages.map((p) => el('a', { href: href(p.url), target: '_blank', rel: 'noopener' }, `${label} – ${p.dept}`)));
}

function resultList(log: PublishLog): HTMLElement {
  return el(
    'section',
    { 'data-k': 'publish-result' },
    el('h3', {}, 'תוצאת הפרסום'),
    log.pages?.length ? pageLinks(log.pages, 'טבלת הציונים במודל') : null,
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

/** A row as the dry run's report shows it: the grade, then comments and files when there are any. */
const cellText = (v: RowValue | undefined) =>
  v ? [v.grade || 'ללא ציון', v.comments ? 'הערות' : '', v.feedbackFiles.join(', ')].filter(Boolean).join(' · ') : 'לא בטבלת הציונים';

/** The dry run's report. `mirror`: the local Moodle's address for this device and its login (null: there is none now). */
function dryRunResult(report: DryRun, mirror: MirrorLink | null): HTMLElement {
  const n = report.notified;
  const quiet = n.waiting + n.notifications + n.emails === 0;
  const code = (text: string) => el('code', { dir: 'ltr' }, text);
  return el(
    'section',
    { 'data-k': 'publish-dry-run-result' },
    el('h3', {}, 'הרצת ניסיון במודל המקומי'),
    el('p', { class: 'sub' }, `${new Date(report.at).toLocaleString('he-IL')} · ${report.rebuilt ? 'המודל המקומי נבנה מחדש מהמודל האמיתי' : 'רשימת הסטודנטים והציונים הועתקו מהמודל האמיתי'}`),
    pageLinks(report.pages, 'טבלת הציונים במודל המקומי', mirror?.url),
    mirror
      ? el('p', { class: 'sub', 'data-k': 'mirror-login' }, 'כניסה למודל המקומי: משתמש ', code(mirror.username), ', סיסמה ', code(mirror.password))
      : el('p', { class: 'sub' }, 'כניסה למודל המקומי: המשתמש teacher, והסיסמה בקובץ ', code('.cache/moodle-local/env')),
    report.differences.length
      ? [
          el('p', { class: 'error' }, 'המודל המקומי אינו זהה למודל האמיתי, ולכן לא פורסם בו דבר. כדאי להריץ שוב עם בנייה מחדש:'),
          el('ul', { dir: 'ltr' }, report.differences.map((d) => el('li', {}, d))),
        ]
      : [
          report.messages.map((m) => el('p', { class: 'sub', dir: 'auto' }, `המודל המקומי: ${m}`)),
          el('p', { class: quiet ? '' : 'error' }, `הודעות לסטודנטים: ${n.waiting} ממתינות, ${n.notifications} נשלחו, ${n.emails} מיילים`),
          el(
            'table',
            { class: 'table publish-table' },
            el('thead', {}, el('tr', {}, ['הגשה', 'סטודנט/ית', 'קורס', 'לפני (המודל האמיתי)', 'אחרי (המודל המקומי)', ''].map((h) => el('th', {}, h)))),
            el(
              'tbody',
              {},
              report.groups.flatMap((g) =>
                g.students.map((s, i) =>
                  el(
                    'tr',
                    { 'data-k': 'dry-run-student', 'data-ok': String(s.ok), class: s.ok ? '' : 'row-warn' },
                    el('td', { class: 'num' }, i ? '' : g.id),
                    el('td', { dir: 'auto' }, s.name),
                    el('td', {}, s.dept),
                    el('td', { dir: 'auto' }, cellText(s.before)),
                    el('td', { dir: 'auto' }, cellText(s.after)),
                    el('td', {}, s.ok ? '✓' : el('span', { class: 'reason', dir: 'auto' }, `✗ ${s.problem ?? ''}`)),
                  ),
                ),
              ),
            ),
          ),
        ],
  );
}

export function publishPanel(ex: string): { node: HTMLElement; dispose(): void } {
  const node = el('section', { class: 'card publish-panel', 'data-k': 'publish' });
  let plan: Plan | null = null;
  let log: PublishLog | null = null;
  let dryRun: DryRun | null = null;
  let mirror: MirrorLink | null = null;
  /** The result the running job writes (a publish's or a dry run's, not a preview's): shown in view when it ends. */
  let resultKey: string | undefined;
  /** Whether the next dry run rebuilds the local Moodle first. */
  let rebuild = false;
  let mode: Mode = 'comments';
  let job: JobSummary | undefined;
  /** The end of a failed job's output: why the preview or the publish stopped. */
  let failure: string[] = [];
  const chosen = new Set<string>();

  const load = async () => {
    try {
      const data = await api<{ plan: Plan | null; log: PublishLog | null; dryRun: DryRun | null; mirror: MirrorLink | null }>('GET', `/api/exercises/${encodeURIComponent(ex)}/moodle/plan`);
      if (data.plan && data.plan.id !== plan?.id) {
        mode = data.plan.mode;
        chosen.clear();
        for (const g of data.plan.groups) if (g.status === 'ready') chosen.add(g.id);
      }
      plan = data.plan;
      log = data.log;
      dryRun = data.dryRun;
      mirror = data.mirror;
    } catch (error) {
      failure = [error instanceof ApiError ? error.message : 'טעינת תוכנית הפרסום נכשלה'];
    }
    draw();
  };

  const run = async (options: object, result?: string) => {
    try {
      job = await api<JobSummary>('POST', '/api/jobs', { kind: 'publish', exercise: ex, options });
      resultKey = result;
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
    void run({ planId: plan.id, groups: groups.map((g) => g.id) }, 'publish-result');
  };

  /** The chosen groups on the local Moodle instead: nothing reaches the real one, so no confirm. */
  const rehearse = () => {
    if (!plan) return;
    void run({ planId: plan.id, groups: plan.groups.filter((g) => chosen.has(g.id)).map((g) => g.id), dryRun: true, ...(rebuild ? { rebuild: true } : {}) }, 'publish-dry-run-result');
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
        el('button', { class: 'btn small', type: 'button', 'data-k': 'publish-dry-run', disabled: running || !plan || spent || !groups.length, onclick: rehearse }, `הרצת ניסיון (${groups.length})`),
        el(
          'label',
          { class: 'opt', 'data-k': 'publish-rebuild' },
          el('input', { type: 'checkbox', checked: rebuild, onchange: (e: Event) => (rebuild = (e.target as HTMLInputElement).checked) }),
          'בנייה מחדש של המודל המקומי (כ-5 דקות)',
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
      dryRun ? dryRunResult(dryRun, mirror) : null,
    ];
    node.replaceChildren(...parts.filter((p): p is HTMLElement => !!p));
  }

  const offJob = onEvent('job', ({ job: incoming }) => {
    if (incoming.id !== job?.id) return;
    job = incoming;
    if (incoming.status !== 'running') {
      const key = incoming.status === 'done' ? resultKey : undefined;
      resultKey = undefined;
      // Its links (to Moodle, or to the local Moodle) are at its top.
      void load().then(() => {
        if (key) node.querySelector(`[data-k="${key}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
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
