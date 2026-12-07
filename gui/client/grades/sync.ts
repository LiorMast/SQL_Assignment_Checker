// Saving the grades tab's edits to the server, per group/comment, and taking in changes made elsewhere.
import type { GradeEdits } from '../../../grader/apply-edits';
import type { SheetChanges } from '../../../grader/sheet-changes';
import { diffEdits, stableJson, type EditsPatch } from '../../shared/edits-patch';
import { api, ApiError } from '../api';
import { toast } from '../dom';
import { prune, type GradesBase, type GradesModel } from './model';

/** What grades.xlsx looks like on the server: open in Excel, and what was changed there (null: nothing). */
export interface ExcelState {
  open: boolean;
  changes: SheetChanges | null;
}

/** GET /api/exercises/:ex/grades */
export interface GradesResponse {
  base: GradesBase;
  edits: GradeEdits;
  excel: ExcelState;
}

export type SyncStatus = 'saving' | 'saved' | 'error' | 'conflict';

/** What the page does when the server's state comes in. */
export interface SyncHooks {
  /** The model's edits or base were replaced with the server's: draw everything again. */
  redraw(): void;
  /** New automatic results are on the server (true) or not any more (false); `refreshResults()` takes them. */
  newResults(waiting: boolean): void;
  /** The latest state of grades.xlsx, after every load. */
  excel(state: ExcelState): void;
}

const SAVE_DELAY_MS = 800;
const RETRY_MS = 5000;
const SECTIONS = ['groups', 'comments'] as const;
/** Refused patches in a row before saving gives up (another writer keeps changing the same keys). */
const MAX_CONFLICT_ROUNDS = 5;

const messageOf = (error: unknown) => (error instanceof ApiError ? error.message : 'שגיאה לא צפויה');

/** "cgroup01", "cgroup01, הערה 201": the keys of a patch, for a message. */
function keysText(patch: EditsPatch): { text: string; count: number } {
  const names = [...Object.keys(patch.groups ?? {}), ...Object.keys(patch.comments ?? {}).map((no) => `הערה ${no}`)];
  return { text: names.join(', '), count: names.length };
}

/**
 * Saves the model's edits about 800 ms after the last change, as a patch of the groups and comments that
 * differ from what the server was last known to hold (`lastSaved`), one request at a time. A refused
 * patch (another device changed the same group) loads the server's values for those keys. Changes from
 * elsewhere (`onRemoteEdits`) are loaded only when nothing here waits to be saved, so they never
 * overwrite a change of this page; new automatic results wait behind a banner (`onNewResults`).
 */
export class GradesSync {
  private lastSaved: GradeEdits;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> | undefined;
  /** Counts the patches sent, so a load that raced a save is not trusted. */
  private generation = 0;
  /** Another device's edits wait to be loaded once nothing here is pending. */
  private remoteEdits = false;
  private loading: Promise<void> | undefined;
  private loadAgain = false;
  private newBase: GradesBase | undefined;
  private baseJson: string;
  /** Set while an Excel import runs: the edits it brings are announced as Excel's. */
  private serverChange: { applied: boolean; message: string } | undefined;
  private disposed = false;

  constructor(
    private readonly model: GradesModel,
    private readonly exercise: string,
    private readonly onStatus: (s: SyncStatus, text: string) => void,
    private readonly hooks: SyncHooks,
  ) {
    this.lastSaved = structuredClone(model.edits);
    this.baseJson = stableJson(model.base);
  }

  private url(route: string): string {
    return `/api/exercises/${encodeURIComponent(this.exercise)}/${route}`;
  }

  private dirty(): boolean {
    return diffEdits(this.lastSaved, this.model.edits) !== undefined;
  }

  /** A change of this page is not saved yet (waiting, on its way, or failed). */
  pending(): boolean {
    return this.timer !== undefined || this.saving !== undefined || this.dirty();
  }

  /** Call after every change of the model: saves about 800 ms after the last one. */
  changed(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), SAVE_DELAY_MS);
  }

  /** Saves now (Ctrl+S, a download, leaving the tab); resolves when nothing is on its way. */
  flush(): Promise<void> {
    return this.save();
  }

  private save(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.saving ??= this.saveLoop().finally(() => {
      this.saving = undefined;
      if (this.remoteEdits && !this.pending()) void this.reload();
    });
    return this.saving;
  }

  private async saveLoop(): Promise<void> {
    let conflictRounds = 0;
    for (;;) {
      const diff = diffEdits(this.lastSaved, this.model.edits);
      if (!diff) return;
      const sent = structuredClone(this.model.edits);
      this.generation++;
      this.onStatus('saving', 'שומר…');
      try {
        await api('PATCH', this.url('edits'), diff);
        this.lastSaved = sent;
        this.onStatus('saved', 'נשמר');
      } catch (error) {
        const conflicts = error instanceof ApiError && error.status === 409 ? (error.data as { conflicts?: EditsPatch } | undefined)?.conflicts : undefined;
        if (conflicts && ++conflictRounds <= MAX_CONFLICT_ROUNDS) {
          // The server refused the whole patch. Its stored values become the base the next patch is checked
          // against; where they mean something else than what this page knew, they also win in the model.
          // The keys that didn't conflict (and a key stored in another form only) are sent again.
          const changes = this.meaningful(conflicts, this.lastSaved);
          this.setKnown(conflicts);
          if (changes) {
            const { text, count } = keysText(changes);
            this.applyServer(changes, `${text} ${count === 1 ? 'שונתה' : 'שונו'} במכשיר אחר – ${count === 1 ? 'נטענה' : 'נטענו'} מחדש`);
            this.onStatus('conflict', `${text} ${count === 1 ? 'שונתה' : 'שונו'} במכשיר אחר`);
          }
          continue;
        }
        const retry = !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
        this.onStatus('error', `השמירה נכשלה: ${messageOf(error)}${retry ? ' · ננסה שוב בעוד כמה שניות' : ''}`);
        if (this.disposed) toast(`השמירה של הציונים נכשלה: ${messageOf(error)}`);
        else if (retry) this.timer = setTimeout(() => void this.save(), RETRY_MS);
        return;
      }
    }
  }

  /**
   * Puts server values into the model and into `lastSaved`, without an undo step. The undo history is
   * cleared: its snapshots predate these values, and undoing would silently put the old ones back.
   */
  private applyServer(values: EditsPatch, message: string): void {
    this.model.replaceKeys(values);
    this.setKnown(values);
    const hadHistory = this.model.undoStack.length > 0 || this.model.redoStack.length > 0;
    this.model.undoStack = [];
    this.model.redoStack = [];
    if (this.disposed) return;
    toast(hadHistory ? `${message} · אי אפשר לבטל שינויים מלפני הטעינה` : message);
    this.hooks.redraw();
  }

  /** Records server values (as stored) in `lastSaved`, the base the server checks the next patch against. */
  private setKnown(values: EditsPatch): void {
    for (const section of SECTIONS) {
      for (const [key, value] of Object.entries(values[section] ?? {})) {
        const target = ((this.lastSaved as unknown as Record<string, Record<string, unknown>>)[section] ??= {});
        if (value === null) delete target[key];
        else target[key] = structuredClone(value);
      }
    }
  }

  /** A group's or comment's edits as JSON after pruning: two stored forms with the same meaning give the same text. */
  private meaning(section: (typeof SECTIONS)[number], key: string, value: unknown): string {
    const one = { version: 1, [section]: value === null || value === undefined ? {} : { [key]: structuredClone(value) } } as GradeEdits;
    prune(one, this.model.base);
    return stableJson((one[section] as Record<string, unknown> | undefined)?.[key] ?? null);
  }

  /**
   * The keys of `values` whose meaning differs from what `known` holds for them. Key order, empty lists or
   * a no-op flag entry are not changes: the echo of this page's own save never counts as another device's.
   */
  private meaningful(values: EditsPatch, known: GradeEdits): EditsPatch | undefined {
    const out: Record<string, Record<string, unknown>> = {};
    for (const section of SECTIONS) {
      for (const [key, value] of Object.entries(values[section] ?? {})) {
        const before = (known[section] as Record<string, unknown> | undefined)?.[key] ?? null;
        if (this.meaning(section, key, value) !== this.meaning(section, key, before)) (out[section] ??= {})[key] = value;
      }
    }
    return out.groups || out.comments ? (out as EditsPatch) : undefined;
  }

  /** The server's edits changed (`changed: edits`): loaded now, or after this page's save. */
  onRemoteEdits(): void {
    this.remoteEdits = true;
    if (!this.pending()) void this.reload();
  }

  /** The automatic results changed (`changed: results`): a banner offers them; nothing here is lost. */
  onNewResults(): void {
    void this.reload();
  }

  /** Takes the new automatic results; the edits stay as they are. */
  refreshResults(): void {
    if (!this.newBase) return;
    this.model.replaceBase(this.newBase);
    this.baseJson = stableJson(this.newBase);
    this.newBase = undefined;
    this.hooks.newResults(false);
    this.hooks.redraw();
  }

  /**
   * Runs a change of the edits on the server (an Excel import or discard), then loads
   * what it changed. Returns whether edits came in, announced with `message` rather than as another device's.
   */
  async fromServer(request: () => Promise<unknown>, message: string): Promise<boolean> {
    const run = { applied: false, message };
    this.serverChange = run;
    try {
      await request();
    } finally {
      await this.reload();
      if (this.serverChange === run) this.serverChange = undefined;
    }
    return run.applied;
  }

  /**
   * Loads the server's state: the Excel state and the results always; the edits only when nothing here
   * is pending and no save went out meanwhile (else after the save).
   */
  reload(): Promise<void> {
    if (this.loading) {
      this.loadAgain = true;
      return this.loading;
    }
    this.loading = this.loadLoop().finally(() => (this.loading = undefined));
    return this.loading;
  }

  private async loadLoop(): Promise<void> {
    do {
      this.loadAgain = false;
      const generation = this.generation;
      // A patch on its way may reach the server after this load is answered.
      const saveInFlight = this.saving !== undefined;
      let body: GradesResponse;
      try {
        body = await api<GradesResponse>('GET', this.url('grades'));
      } catch {
        return; // the next event or change tries again
      }
      if (this.disposed) return;
      this.hooks.excel(body.excel);
      this.takeBase(body.base);
      if (this.pending()) this.remoteEdits = true;
      else if (saveInFlight || generation !== this.generation) this.loadAgain = true; // a save finished meanwhile: this answer may predate it
      else this.takeEdits(body.edits);
    } while (this.loadAgain);
  }

  private takeBase(base: GradesBase): void {
    const json = stableJson(base);
    this.newBase = json === this.baseJson ? undefined : base;
    this.hooks.newResults(this.newBase !== undefined);
  }

  private takeEdits(edits: GradeEdits): void {
    this.remoteEdits = false;
    const diff = diffEdits(this.lastSaved, edits);
    // Compared by meaning, so the server's stored form of this page's own save is no change. A key stored in
    // another form only keeps its known base: a patch on it that is refused for that is sent again (saveLoop).
    const changes = diff && this.meaningful(diff.patch, this.lastSaved);
    if (!changes) return;
    const server = this.serverChange;
    if (server) server.applied = true;
    const { text, count } = keysText(changes);
    this.applyServer(changes, server ? server.message : `${text} ${count === 1 ? 'שונתה' : 'שונו'} במכשיר אחר – ${count === 1 ? 'נטענה' : 'נטענו'} מחדש`);
    // The server's values may not be in the pruned form this page saves: saving brings the file in line.
    if (this.dirty()) this.changed();
  }

  /** The tab is closed: a change still waiting is saved now; nothing is drawn any more. */
  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined || this.dirty()) void this.save();
  }
}
