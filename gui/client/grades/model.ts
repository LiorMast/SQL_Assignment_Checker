// The grades editor's state and operations (no DOM, no node: imports: bundled for the browser and tested in Node).
// Ported from the standalone grades viewer; the rules for applying edits are the shared applyEdits / gradeOf.
import { applyEdits, autoFlagsOf, FIRST_MANUAL_NO, tablePoints, type GradeEdits, type GroupEdits } from '../../../grader/apply-edits';
import type { Comment } from '../../../grader/comments';
import { courseList, courseOf } from '../../../grader/courses';
import { adjustmentFor, computedGradeOf, deductionsOf, gradeOf } from '../../../grader/grade';
import type { Flag, StudentResult, Suggestion } from '../../../grader/types';
import type { EditsPatch } from '../../shared/edits-patch';

export interface GradesBase {
  meta: { exercise: string; title: string; sheetName: string; gradeHeader: string; commentsVersion: string };
  /** The exercise's comments table (key -> comment), as in the exercise registry. */
  comments: Record<string, Comment>;
  results: StudentResult[];
  /** Submissions whose results are older than their members (derived on the server until the next grade run). */
  stale: string[];
  /** Each submission's course by ID (`coursesOf`): the list is split by course when there are several. */
  courses: Record<string, string>;
}

export interface GroupView {
  name: string;
  /** The group's course (its Moodle department). */
  course: string;
  r: StudentResult;
  auto: StudentResult;
  ge: GroupEdits | undefined;
  /** The automatic flags and the accepted suggestions: what the hand edits start from. */
  autoFlags: Flag[];
  removed: StudentResult['flags'];
  /** The AI's suggestions with the grader's decision (the file's `status`, pending when none). */
  suggestions: (Suggestion & { status: 'pending' | 'accepted' | 'rejected' })[];
  aiPending: number;
  students: string[];
  /** The members' ID numbers (ת״ז) from the PDF. */
  idNumbers: string[];
  /** The deductions that count (each section capped), as `gradeOf` takes them. */
  deducted: number;
  /** The grade the comments give, whatever was typed: what "follow the deductions" means. */
  computed: number;
  grade: number | undefined;
  /** The members changed after grading: a re-grade updates the procedure notes. */
  stale: boolean;
  needsReview: boolean;
  edited: boolean;
  checked: boolean;
  haystack: string;
}

export interface GradesView {
  groups: GroupView[];
  /** The courses to split the list by, a tab each (`courseList`): empty when the groups are from one department. */
  courses: string[];
  comments: Comment[];
  /** By comment number: how many groups have it. */
  uses: Map<number, number>;
  /** By comment number, then by course: how many of the course's groups have it. */
  courseUses: Map<number, Map<string, number>>;
  byName: Map<string, GroupView>;
}


const MAX_UNDO = 300;
const nameOf = (r: StudentResult) => r.group ?? r.id;

const automaticOf = (base: GradesBase, name: string) => base.results.find((r) => nameOf(r) === name);

/** The group's automatic flags and its accepted suggestions: a suggestion becomes a flag like an automatic one. */
const autoFlagsOfGroup = (base: GradesBase, edits: GradeEdits, name: string): Flag[] => {
  const auto = automaticOf(base, name);
  return auto ? autoFlagsOf(auto, edits.groups?.[name], base.comments) : [];
};
const isAutomatic = (base: GradesBase, edits: GradeEdits, name: string, no: number) => autoFlagsOfGroup(base, edits, name).some((f) => f.no === no);

/** Drops empty objects, so the file only holds real edits. Changes and returns `edits`. */
export function prune(edits: GradeEdits, base: GradesBase): GradeEdits {
  for (const [no, c] of Object.entries(edits.comments ?? {})) {
    if (c.text === undefined && c.points === undefined && c.max === undefined) delete edits.comments![no];
  }
  for (const [name, g] of Object.entries(edits.groups ?? {})) {
    for (const [no, f] of Object.entries(g.flags ?? {})) {
      if (f && f.points === undefined && f.detail === undefined && isAutomatic(base, edits, name, Number(no))) delete g.flags![no];
    }
    if (g.flags && !Object.keys(g.flags).length) delete g.flags;
    if (g.suggestions && !Object.keys(g.suggestions).length) delete g.suggestions;
    for (const [no, items] of Object.entries(g.suggestionItems ?? {})) if (!Object.keys(items).length) delete g.suggestionItems![no];
    if (g.suggestionItems && !Object.keys(g.suggestionItems).length) delete g.suggestionItems;
    if (g.dismissed && !g.dismissed.length) delete g.dismissed;
    if (g.notes && !g.notes.length) delete g.notes;
    if (!g.graded) delete g.graded;
    if (!g.adjust) delete g.adjust;
    if (!g.checked) delete g.checked;
    if (!Object.keys(g).length) delete edits.groups![name];
  }
  if (edits.comments && !Object.keys(edits.comments).length) delete edits.comments;
  if (edits.groups && !Object.keys(edits.groups).length) delete edits.groups;
  return edits;
}

export function nextManualNo(base: GradesBase, edits: GradeEdits): number {
  const used = [...Object.values(base.comments).map((c) => c.no), ...Object.keys(edits.comments ?? {}).map(Number)];
  return Math.max(FIRST_MANUAL_NO - 1, ...used.filter((n) => n >= FIRST_MANUAL_NO)) + 1;
}

export function buildView(base: GradesBase, edits: GradeEdits): GradesView {
  const applied = applyEdits(base.results, base.comments, edits);
  const groups = applied.results.map((r): GroupView => {
    const name = nameOf(r);
    const auto = automaticOf(base, name)!;
    const ge = edits.groups?.[name];
    const autoFlags = autoFlagsOfGroup(base, edits, name);
    const removed = autoFlags.filter((f) => ge?.flags?.[f.no] === null);
    const suggestions = (r.suggestions ?? []).map((s) => ({ ...s, status: s.status ?? 'pending' }));
    const students = r.group ? (r.students ?? []) : [r.id];
    const idNumbers = r.idNumbers ?? [];
    const deducted = deductionsOf(r);
    const stale = base.stale.includes(r.id);
    return {
      name, course: courseOf(base.courses, r.id), r, auto, ge, autoFlags, removed, suggestions, aiPending: suggestions.filter((s) => s.status === 'pending').length, students, idNumbers, deducted, computed: computedGradeOf(r),
      grade: gradeOf(r),
      stale,
      needsReview: !r.graded || r.review.length > 0 || stale,
      edited: !!r.edited,
      checked: !!r.checked,
      haystack: [name, ...students, ...idNumbers, ...r.flags.flatMap((f) => [f.text, f.detail ?? '']), ...r.review].join('\n').toLowerCase(),
    };
  });
  const uses = new Map<number, number>();
  const courseUses = new Map<number, Map<string, number>>();
  for (const g of groups) {
    for (const f of g.r.flags) {
      uses.set(f.no, (uses.get(f.no) ?? 0) + 1);
      const byCourse = courseUses.get(f.no) ?? courseUses.set(f.no, new Map()).get(f.no)!;
      byCourse.set(g.course, (byCourse.get(g.course) ?? 0) + 1);
    }
  }
  return { groups, courses: courseList(groups.map((g) => g.course)), comments: Object.values(applied.comments), uses, courseUses, byName: new Map(groups.map((g) => [g.name, g])) };
}

const groupEdits = (edits: GradeEdits, name: string): GroupEdits => ((edits.groups ??= {})[name] ??= {});
const flagEdits = (edits: GradeEdits, name: string, no: number) => {
  const g = groupEdits(edits, name);
  g.flags ??= {};
  return (g.flags[no] ??= {});
};

export class GradesModel {
  view: GradesView;
  undoStack: string[] = [];
  redoStack: string[] = [];

  constructor(public base: GradesBase, public edits: GradeEdits) {
    this.view = buildView(base, edits);
  }

  /** The edits as the file holds them (pruned), for saving and comparing. */
  editsJson(): string {
    return JSON.stringify(prune(structuredClone(this.edits), this.base), null, 2) + '\n';
  }

  private rebuild(): void {
    this.view = buildView(this.base, this.edits);
  }

  /** Every change goes through here: one undo step. Returns false when nothing changed. */
  commit(change: (e: GradeEdits) => void): boolean {
    const before = JSON.stringify(this.edits);
    change(this.edits);
    prune(this.edits, this.base);
    if (JSON.stringify(this.edits) === before) return false;
    this.undoStack.push(before);
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.rebuild();
    return true;
  }

  undo(): boolean {
    if (!this.undoStack.length) return false;
    this.redoStack.push(JSON.stringify(this.edits));
    this.edits = JSON.parse(this.undoStack.pop()!) as GradeEdits;
    this.rebuild();
    return true;
  }

  redo(): boolean {
    if (!this.redoStack.length) return false;
    this.undoStack.push(JSON.stringify(this.edits));
    this.edits = JSON.parse(this.redoStack.pop()!) as GradeEdits;
    this.rebuild();
    return true;
  }

  /** Server values for some groups/comments (null = none), applied without an undo step. */
  replaceKeys(patch: EditsPatch): void {
    for (const section of ['groups', 'comments'] as const) {
      const changes = patch[section] as Record<string, unknown> | undefined;
      if (!changes) continue;
      const target = ((this.edits as unknown as Record<string, Record<string, unknown>>)[section] ??= {});
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) delete target[key];
        else target[key] = structuredClone(value);
      }
    }
    prune(this.edits, this.base);
    this.rebuild();
  }

  replaceBase(base: GradesBase): void {
    this.base = base;
    this.rebuild();
  }

  /** The value a comment of a group has without an own hand value. */
  private flagDefault(name: string, no: number): { points: number; detail: string } {
    const auto = autoFlagsOfGroup(this.base, this.edits, name).find((f) => f.no === no);
    const comment = this.view.comments.find((c) => c.no === no);
    if (auto) return { points: tablePoints(auto, comment, this.edits) ?? auto.points, detail: auto.detail ?? '' };
    return { points: comment?.points ?? 0, detail: '' };
  }

  private baseComment(no: number): Comment | undefined {
    return Object.values(this.base.comments).find((c) => c.no === no);
  }

  /** How many places (items) the AI gave the group's suggestion `no`. */
  private placesOf(name: string, no: number): number {
    return automaticOf(this.base, name)?.suggestions?.find((s) => s.no === no)?.places?.length ?? 0;
  }

  /** Sets the decision on the whole suggestion `no` in the group's edits `g`. */
  private static settle(g: GroupEdits, no: number, status: 'accepted' | 'rejected' | undefined): void {
    const was = g.suggestions?.[no];
    // A flag entry of the same comment is the grader's own (hand-added, or from Excel): it stays on reject and reset,
    // and on accept it keeps its points and detail. Only the values given to an accepted suggestion's flag go with it.
    if (status === 'accepted') {
      if (g.flags?.[no] === null) delete g.flags[no];
    } else if (was === 'accepted') delete g.flags?.[no];
    if (status) (g.suggestions ??= {})[no] = status;
    else delete g.suggestions?.[no];
  }

  /** Accepting decides the items left (the rejected ones stay rejected); rejecting and resetting decide them all. */
  private decide(name: string, nos: number[], status: 'accepted' | 'rejected' | undefined): boolean {
    return this.commit((e) => {
      const g = groupEdits(e, name);
      for (const no of nos) {
        const items = g.suggestionItems?.[no];
        if (status === 'accepted' && items) {
          for (let i = 0; i < this.placesOf(name, no); i++) items[i] ??= 'accepted';
          if (!Object.values(items).includes('accepted')) delete g.suggestionItems![no];
        } else delete g.suggestionItems?.[no];
        GradesModel.settle(g, no, status);
      }
    });
  }

  /** The grader's decision on one item of a suggestion; the suggestion is settled once every item is decided. */
  private decideItem(name: string, no: number, item: number, status: 'accepted' | 'rejected' | undefined): boolean {
    const count = this.placesOf(name, no);
    if (item < 0 || item >= count) return false;
    return this.commit((e) => {
      const g = groupEdits(e, name);
      const items = ((g.suggestionItems ??= {})[no] ??= {});
      // A suggestion decided as a whole has every item decided that way.
      const whole = g.suggestions?.[no];
      if (whole) for (let i = 0; i < count; i++) items[i] ??= whole;
      if (status) items[item] = status;
      else delete items[item];
      const decided = Array.from({ length: count }, (_, i): 'accepted' | 'rejected' | undefined => items[i]);
      GradesModel.settle(g, no, decided.includes(undefined) ? undefined : decided.includes('accepted') ? 'accepted' : 'rejected');
    });
  }

  readonly ops = {
    setPoints: (name: string, no: number, points: number): boolean =>
      this.commit((e) => {
        const f = flagEdits(e, name, no);
        if (points === this.flagDefault(name, no).points) delete f.points;
        else f.points = points;
      }),
    setDetail: (name: string, no: number, detail: string): boolean =>
      this.commit((e) => {
        const f = flagEdits(e, name, no);
        if (detail === this.flagDefault(name, no).detail) delete f.detail;
        else f.detail = detail;
      }),
    remove: (name: string, no: number): boolean =>
      this.commit((e) => {
        const g = groupEdits(e, name);
        if (isAutomatic(this.base, e, name, no)) (g.flags ??= {})[no] = null;
        else delete g.flags?.[no];
      }),
    restore: (name: string, no: number): boolean =>
      this.commit((e) => { delete groupEdits(e, name).flags?.[no]; }),
    add: (name: string, no: number): boolean =>
      this.commit((e) => {
        const g = groupEdits(e, name);
        if (isAutomatic(this.base, e, name, no)) delete g.flags?.[no];
        else (g.flags ??= {})[no] ??= {};
      }),
    /** The comment `no`, already on the group, is deducted once more: its table points are added to the flag's (up to its max). */
    deductAgain: (name: string, no: number): boolean => {
      const flag = this.view.byName.get(name)?.r.flags.find((f) => f.no === no);
      const comment = this.view.comments.find((c) => c.no === no);
      if (!flag || !comment) return false;
      return this.ops.setPoints(name, no, Math.min(flag.points + comment.points, comment.max ?? Infinity));
    },
    /**
     * The other way: the comment's table points come off the flag's. A hand-added comment left with nothing to deduct
     * leaves the group; an automatic one stays, at 0 at least.
     */
    giveBack: (name: string, no: number): boolean => {
      const g = this.view.byName.get(name);
      const flag = g?.r.flags.find((f) => f.no === no);
      const comment = this.view.comments.find((c) => c.no === no);
      if (!g || !flag || !comment) return false;
      const left = flag.points - comment.points;
      if (left <= 0 && !g.autoFlags.some((f) => f.no === no)) return this.ops.remove(name, no);
      return this.ops.setPoints(name, no, Math.max(0, left));
    },
    addNew: (name: string, text: string, points: number): boolean =>
      this.commit((e) => {
        const no = nextManualNo(this.base, e);
        (e.comments ??= {})[no] = { text, points };
        (groupEdits(e, name).flags ??= {})[no] = {};
      }),
    /** The grader's decision on an AI suggestion. Values typed for the flag an accepted suggestion made go with it when it is undone; the grader's own flag of the same comment stays. */
    acceptSuggestion: (name: string, no: number): boolean => this.decide(name, [no], 'accepted'),
    rejectSuggestion: (name: string, no: number): boolean => this.decide(name, [no], 'rejected'),
    /** Back to pending. */
    resetSuggestion: (name: string, no: number): boolean => this.decide(name, [no], undefined),
    /** One item (place) of a suggestion with several; undefined: back to pending. */
    decideItem: (name: string, no: number, item: number, status: 'accepted' | 'rejected' | undefined): boolean => this.decideItem(name, no, item, status),
    /** Accepts every suggestion still pending, as one step. */
    acceptAllSuggestions: (name: string): boolean =>
      this.decide(name, (this.view.byName.get(name)?.suggestions ?? []).filter((s) => s.status === 'pending').map((s) => s.no), 'accepted'),
    /**
     * The grade the grader wants, kept as its difference from the computed grade (`adjust`), so the grade still follows
     * the comments and their points; undefined: follow the deductions again. An ungraded group gets its grade.
     */
    setGrade: (name: string, grade: number | undefined): boolean =>
      this.commit((e) => {
        const g = groupEdits(e, name);
        const adjust = grade === undefined ? undefined : adjustmentFor(this.view.byName.get(name)?.computed ?? 100, grade);
        if (adjust === undefined) delete g.adjust;
        else g.adjust = adjust;
        if (grade !== undefined && !this.view.byName.get(name)?.r.graded) g.graded = true;
      }),
    setGraded: (name: string): boolean =>
      this.commit((e) => { groupEdits(e, name).graded = true; }),
    dismiss: (name: string, reason: string, on: boolean): boolean =>
      this.commit((e) => {
        const g = groupEdits(e, name);
        g.dismissed = (g.dismissed ?? []).filter((r) => r !== reason);
        if (on) g.dismissed.push(reason);
      }),
    dismissAll: (name: string): boolean =>
      this.commit((e) => {
        const g = groupEdits(e, name);
        g.dismissed = [...new Set([...(g.dismissed ?? []), ...(automaticOf(this.base, name)?.review ?? [])])];
        delete g.notes;
      }),
    addNote: (name: string, note: string): boolean =>
      this.commit((e) => { (groupEdits(e, name).notes ??= []).push(note); }),
    removeNote: (name: string, index: number): boolean =>
      this.commit((e) => { groupEdits(e, name).notes?.splice(index, 1); }),
    resetGroup: (name: string): boolean =>
      this.commit((e) => {
        // The "checked" mark is a status, not an edit: it stays.
        const checked = e.groups?.[name]?.checked;
        delete e.groups?.[name];
        if (checked) groupEdits(e, name).checked = true;
      }),
    setChecked: (name: string, on: boolean): boolean =>
      this.commit((e) => {
        const g = groupEdits(e, name);
        if (on) g.checked = true;
        else delete g.checked;
      }),
    setCommentText: (no: number, text: string): boolean =>
      this.commit((e) => {
        const base = this.baseComment(no);
        const c = ((e.comments ??= {})[no] ??= {});
        if (base && text === base.text) delete c.text;
        else c.text = text;
      }),
    setCommentPoints: (no: number, points: number): boolean =>
      this.commit((e) => {
        const base = this.baseComment(no);
        const c = ((e.comments ??= {})[no] ??= {});
        if (base && points === base.points) delete c.points;
        else c.points = points;
      }),
    /** A per-unit comment's cap, for every group. */
    setCommentMax: (no: number, max: number): boolean =>
      this.commit((e) => {
        const base = this.baseComment(no);
        if (!base?.perUnit) return;
        const c = ((e.comments ??= {})[no] ??= {});
        if (max === base.max) delete c.max;
        else c.max = max;
      }),
    resetComment: (no: number): boolean =>
      this.commit((e) => { delete e.comments?.[no]; }),
    /** Returns the new comment's number. */
    addComment: (text: string, points: number): number => {
      let no = 0;
      this.commit((e) => {
        no = nextManualNo(this.base, e);
        (e.comments ??= {})[no] = { text, points };
      });
      return no;
    },
    deleteComment: (no: number): boolean =>
      this.commit((e) => {
        delete e.comments?.[no];
        for (const g of Object.values(e.groups ?? {})) delete g.flags?.[no];
      }),
  };
}
