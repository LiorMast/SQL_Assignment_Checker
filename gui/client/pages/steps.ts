/** The steps tab: one card per pipeline step with its options, a start button and the live log. */
import type { JobKind, JobSummary } from '../../events';
import { api, ApiError } from '../api';
import { el, setBusy, toast } from '../dom';
import { onEvent } from '../events';

interface Step {
  kind: Exclude<JobKind, 'selftest'>;
  title: string;
  text: string;
}

const STEPS: Step[] = [
  { kind: 'fetch', title: 'הורדה ממודל', text: 'מוריד מ-Moodle את ההגשות ואת גיליונות הציונים של שני הקורסים ומחליף את העותקים המקומיים. קריאה בלבד: אף סטודנט לא מקבל הודעה.' },
  { kind: 'grade', title: 'בדיקה', text: 'מכין את ההגשות, מריץ את ה-DDL ב-SQL Server, מבקש הצעות מה-AI ומפיק ציונים והערות.' },
  { kind: 'report', title: 'עדכון דוחות', text: 'כותב מחדש את הדוחות מהתוצאות ומהעריכות הידניות, בלי לבדוק מחדש.' },
];

const STATUS_TEXT: Record<JobSummary['status'], string> = { running: 'רץ…', done: 'הסתיים', failed: 'נכשל', stopped: 'נעצר' };

/** The log keeps this many lines in the page (the server keeps 5000). */
const MAX_LOG_LINES = 5000;

function field(label: string, input: HTMLElement): HTMLElement {
  return el('label', { class: 'opt' }, el('span', {}, label), input);
}

const checkbox = (name: string) => el('input', { type: 'checkbox', name });

/** The options form for a step, and a reader that returns the options object to send. */
function optionsFor(kind: Step['kind']): { nodes: HTMLElement[]; read(): Record<string, unknown> } {
  if (kind !== 'grade') return { nodes: [], read: () => ({}) };
  const student = el('input', { class: 'field', type: 'text', name: 'student', dir: 'ltr', autocomplete: 'off', placeholder: '123456', inputmode: 'numeric' });
  const refreshAi = checkbox('refreshAi');
  const skipAi = checkbox('skipAi');
  return {
    nodes: [field('רק הגשה (מזהה)', student), field('בקשת הצעות AI מחדש', refreshAi), field('בלי AI', skipAi)],
    read: () => ({ student: student.value.trim(), refreshAi: refreshAi.checked, skipAi: skipAi.checked }),
  };
}

function stepCard(step: Step, exercise: string, state: PageState): HTMLElement {
  const options = optionsFor(step.kind);
  const status = el('span', { class: 'job-status', role: 'status' });
  const log = el('pre', { class: 'job-log', dir: 'ltr', tabindex: 0, 'aria-label': `פלט: ${step.title}`, hidden: true });
  const start = el('button', { class: 'btn primary small', type: 'button' }, 'התחלה');
  const stop = el('button', { class: 'btn small danger', type: 'button', hidden: true }, 'עצירה');
  const card = el(
    'article',
    { class: 'card step', 'data-step': step.kind },
    el('h2', {}, step.title),
    el('p', { class: 'sub' }, step.text),
    options.nodes.length > 0 && el('div', { class: 'opts' }, options.nodes),
    el('div', { class: 'actions' }, start, stop, status),
    log,
  );

  let current: string | undefined;
  let job: JobSummary | undefined;
  const lines: string[] = [];
  const render = () => {
    const running = job?.status === 'running';
    status.textContent = job ? `${STATUS_TEXT[job.status]}${job.exitCode !== undefined && job.status === 'failed' ? ` (קוד ${job.exitCode})` : ''}` : '';
    status.className = `job-status ${job?.status ?? ''}`;
    stop.hidden = !running;
    start.disabled = state.running;
  };
  const showLines = (all: string[]) => {
    lines.splice(0, lines.length, ...all);
    log.hidden = false;
    log.textContent = lines.join('\n');
    log.scrollTop = log.scrollHeight;
  };
  const append = (line: string) => {
    // Stick to the bottom only when the grader hasn't scrolled up to read.
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
    lines.push(line);
    if (lines.length > MAX_LOG_LINES) {
      lines.splice(0, lines.length - MAX_LOG_LINES);
      log.textContent = lines.join('\n');
    } else log.append(`${lines.length > 1 ? '\n' : ''}${line}`);
    log.hidden = false;
    if (atBottom) log.scrollTop = log.scrollHeight;
  };

  const adopt = async (next: JobSummary) => {
    current = next.id;
    job = next;
    render();
    try {
      const full = await api<JobSummary & { lines: string[] }>('GET', `/api/jobs/${encodeURIComponent(next.id)}`);
      if (current === next.id) {
        showLines(full.lines);
        job = full;
        render();
      }
    } catch {
      /* the log stays empty */
    }
  };

  start.addEventListener('click', async () => {
    setBusy(start, true);
    try {
      const started = await api<JobSummary>('POST', '/api/jobs', { kind: step.kind, exercise, options: options.read() });
      lines.length = 0;
      log.textContent = '';
      log.hidden = false;
      current = started.id;
      job = started;
      state.running = true;
      state.cards.forEach((c) => c.render());
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'ההפעלה נכשלה');
    } finally {
      setBusy(start, false);
      render();
    }
  });
  stop.addEventListener('click', () => {
    if (!current) return;
    setBusy(stop, true);
    api('POST', `/api/jobs/${encodeURIComponent(current)}/stop`).then(
      () => setBusy(stop, false),
      (error: unknown) => {
        setBusy(stop, false);
        toast(error instanceof ApiError ? error.message : 'העצירה נכשלה');
      },
    );
  });

  state.cards.push({
    step,
    render,
    onJob(incoming) {
      if (incoming.kind !== step.kind || incoming.exercise !== exercise) return;
      if (current !== incoming.id) void adopt(incoming);
      else {
        job = incoming;
        render();
      }
    },
    onLine(id, line) {
      if (id === current) append(line);
    },
    adopt,
  });
  render();
  return card;
}

interface CardHandle {
  step: Step;
  render(): void;
  onJob(job: JobSummary): void;
  onLine(id: string, line: string): void;
  adopt(job: JobSummary): Promise<void>;
}

interface PageState {
  /** Some job is running (only one runs at a time, so every start button waits). */
  running: boolean;
  cards: CardHandle[];
}

export async function stepsPage(panel: HTMLElement, ex: string): Promise<() => void> {
  const { jobs } = await api<{ jobs: JobSummary[] }>('GET', '/api/jobs');
  const state: PageState = { running: jobs.some((j) => j.status === 'running'), cards: [] };
  const cards = STEPS.map((s) => stepCard(s, ex, state));
  panel.append(el('div', { class: 'cards' }, cards));
  // Each card shows its step's latest job for this exercise (jobs are newest first).
  for (const card of state.cards) {
    const latest = jobs.find((j) => j.kind === card.step.kind && j.exercise === ex);
    if (latest) void card.adopt(latest);
  }
  const offs = [
    onEvent('job', (e) => {
      const seen = jobs.findIndex((j) => j.id === e.job.id);
      if (seen >= 0) jobs[seen] = e.job;
      else jobs.unshift(e.job);
      state.running = jobs.some((j) => j.status === 'running');
      for (const card of state.cards) {
        card.onJob(e.job);
        card.render();
      }
    }),
    onEvent('job-line', (e) => state.cards.forEach((c) => c.onLine(e.id, e.line))),
  ];
  return () => offs.forEach((off) => off());
}
