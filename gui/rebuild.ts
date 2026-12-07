import { exercises } from '../exercises/registry';
import { busyMessage, tryLock } from '../grader/lock';
import { writeOutputs, type OutputReport } from '../grader/output';
import { resultsDir } from '../grader/paths';
import { readRawResults } from '../grader/results';
import type { StudentResult } from '../grader/types';
import type { EventHub } from './events';
import { HttpError } from './http';

/** The exercise's automatic results (results.json), as `npm run report` reads them. */
export function loadAutomaticResults(exercise: string): StudentResult[] {
  let results: StudentResult[] | undefined;
  try {
    results = readRawResults(exercise);
  } catch {
    throw new HttpError(500, 'קובץ התוצאות פגום');
  }
  if (!results) throw new HttpError(404, 'אין עדיין תוצאות בדיקה לתרגיל הזה');
  return results;
}

/** Hebrew-only summary of the outputs that failed (file names without folders, no error text). */
const failedSummary = (failed: string[]) => `הקבצים הבאים לא נכתבו: ${failed.map((f) => f.split(':')[0]).join(', ')}`;

const BLOCKED_MESSAGE = {
  open: 'grades.xlsx פתוח באקסל, ולכן לא עודכן',
  changed: 'grades.xlsx שונה באקסל ועדיין לא יובא, ולכן לא עודכן',
} as const;

/**
 * Rewrites an exercise's reports (the same work as `npm run report`) a few seconds after the last save,
 * under the exercise lock. Progress goes to the pages as `rebuild` events.
 */
export class Rebuilder {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private closed = false;
  /** Exercises being rebuilt by this process, and the work (the file lock can't tell two of our own rebuilds apart). */
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    private readonly hub: EventHub,
    private readonly delayMs = Number(process.env.GUI_REBUILD_DELAY_MS) || 5000,
  ) {}

  /** (Re)starts the countdown for the exercise; a busy exercise is retried after the same delay. */
  schedule(exercise: string): void {
    if (this.closed) return;
    clearTimeout(this.timers.get(exercise));
    this.hub.broadcast({ type: 'rebuild', exercise, state: 'pending' });
    const timer = setTimeout(() => {
      this.timers.delete(exercise);
      void this.runScheduled(exercise);
    }, this.delayMs);
    this.timers.set(exercise, timer);
  }

  private async runScheduled(exercise: string): Promise<void> {
    try {
      if ((await this.runNow(exercise)) === 'busy') this.schedule(exercise);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(`rebuild of ${exercise} failed:`, error);
      this.hub.broadcast({ type: 'rebuild', exercise, state: 'failed', message: error instanceof HttpError ? error.message : 'בניית הדוחות נכשלה' });
    }
  }

  /** Rebuilds now; 'busy' when a grade/fetch/report holds the exercise's lock. Excel changes block grades.xlsx unless `overwriteExcel`. */
  async runNow(exercise: string, opts: { overwriteExcel?: boolean } = {}): Promise<OutputReport | 'busy'> {
    const info = exercises[exercise];
    if (!info) throw new HttpError(404, 'אין תרגיל כזה');
    if (this.running.has(exercise)) return 'busy';
    const lock = tryLock(exercise, 'report');
    if ('heldBy' in lock) {
      console.log(busyMessage(exercise, lock.heldBy));
      return 'busy';
    }
    let done!: () => void;
    this.running.set(exercise, new Promise<void>((resolve) => (done = resolve)));
    try {
      const report = await writeOutputs(resultsDir(exercise), info, loadAutomaticResults(exercise), { overwriteExcel: opts.overwriteExcel });
      if (report.failed.length) this.hub.broadcast({ type: 'rebuild', exercise, state: 'failed', message: failedSummary(report.failed) });
      else if (report.excelBlocked) this.hub.broadcast({ type: 'rebuild', exercise, state: 'blocked', message: BLOCKED_MESSAGE[report.excelBlocked] });
      else this.hub.broadcast({ type: 'rebuild', exercise, state: 'done' });
      return report;
    } finally {
      this.running.delete(exercise);
      lock.release();
      done();
    }
  }

  /**
   * Waits for this process's rebuild of the exercise when one runs: it takes a moment, so an action that needs the
   * lock (a sync, a publish, an Excel import) waits for it instead of failing. A grade or fetch is not waited for.
   */
  async settled(exercise: string): Promise<void> {
    await this.running.get(exercise);
  }

  /** Cancels the pending countdowns; later calls to `schedule` do nothing. */
  close(): void {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
