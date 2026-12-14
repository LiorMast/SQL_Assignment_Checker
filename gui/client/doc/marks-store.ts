// The document view's marks of one submission: the local copy, each change saved in order, and "undo mark" (separate
// from the grade edits' undo). A failed save puts the local copy back and says so.
import type { DocInfo, Mark } from '../../shared/doc';
import { api } from '../api';
import { toast } from '../dom';

/** What undoes a change: put a mark back, or delete one; `also` runs with it (e.g. removes the flag the gesture added). */
interface Inverse {
  put?: Mark;
  del?: string;
  also?: () => void;
}

const SAVE_FAILED = 'שמירת הסימון נכשלה';

/** 16 hex characters (crypto.randomUUID is missing over plain http on the LAN). */
export function newMarkId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export class MarksStore {
  marks: Mark[] = [];
  private undos: Inverse[] = [];
  /** The saves, one after another: a quick undo never reaches the server before the change it undoes. */
  private queue: Promise<unknown> = Promise.resolve();
  private saving = 0;
  /** Counts local changes, so a reload that raced one is asked again. */
  private changes = 0;
  private reloadAfterSave = false;

  constructor(
    private readonly exercise: string,
    private readonly id: string,
    private readonly onChange: (marks: Mark[]) => void,
  ) {}

  private get base(): string {
    return `/api/exercises/${encodeURIComponent(this.exercise)}/submissions/${encodeURIComponent(this.id)}`;
  }

  /** The marks as the server sent them. */
  reset(marks: Mark[]): void {
    this.marks = marks;
    this.onChange(marks);
  }

  add(mark: Mark, undoAlso?: () => void): Promise<void> {
    return this.change(mark, undefined, { del: mark.id, also: undoAlso });
  }

  update(mark: Mark): Promise<void> {
    const old = this.marks.find((m) => m.id === mark.id);
    return old ? this.change(mark, undefined, { put: old }) : this.add(mark);
  }

  remove(markId: string, undoAlso?: () => void): Promise<void> {
    const old = this.marks.find((m) => m.id === markId);
    return old ? this.change(undefined, markId, { put: old, also: undoAlso }) : Promise.resolve();
  }

  /** Resolves once every change made so far was saved (or failed). */
  settled(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  canUndo(): boolean {
    return this.undos.length > 0;
  }

  async undo(): Promise<boolean> {
    const inverse = this.undos.pop();
    if (!inverse) return false;
    const id = inverse.put?.id ?? inverse.del!;
    const now = this.marks.find((m) => m.id === id);
    this.apply(inverse.put, inverse.del);
    inverse.also?.();
    if (!(await this.send(inverse.put, inverse.del))) {
      // The mark stays as it was; the flag the gesture added was removed on its own undo step of the grade edits.
      this.undos.push({ put: inverse.put, del: inverse.del });
      this.apply(now, now ? undefined : id);
    }
    return true;
  }

  async reload(): Promise<void> {
    if (this.saving) {
      this.reloadAfterSave = true;
      return;
    }
    const changes = this.changes;
    let info: DocInfo;
    try {
      info = await api<DocInfo>('GET', `${this.base}/doc`);
    } catch {
      return;
    }
    if (changes !== this.changes) return this.reload();
    this.reset(info.marks);
  }

  private async change(put: Mark | undefined, del: string | undefined, inverse: Inverse): Promise<void> {
    this.undos.push(inverse);
    this.apply(put, del);
    if (await this.send(put, del)) return;
    this.undos = this.undos.filter((u) => u !== inverse);
    this.apply(inverse.put, inverse.del);
    inverse.also?.();
  }

  private apply(put: Mark | undefined, del: string | undefined): void {
    this.changes++;
    let next = del ? this.marks.filter((m) => m.id !== del) : this.marks;
    if (put) next = next.some((m) => m.id === put.id) ? next.map((m) => (m.id === put.id ? put : m)) : [...next, put];
    this.marks = next;
    this.onChange(next);
  }

  /** Saves one change after those before it; false (and a toast) when it failed. */
  private send(put: Mark | undefined, del: string | undefined): Promise<boolean> {
    this.saving++;
    const url = `${this.base}/marks/${encodeURIComponent(put?.id ?? del!)}`;
    const done = this.queue.then(() => (put ? api('PUT', url, put) : api('DELETE', url))).then(
      () => true,
      () => {
        toast(SAVE_FAILED);
        return false;
      },
    );
    this.queue = done;
    return done.finally(() => {
      if (--this.saving === 0 && this.reloadAfterSave) {
        this.reloadAfterSave = false;
        void this.reload();
      }
    });
  }
}
