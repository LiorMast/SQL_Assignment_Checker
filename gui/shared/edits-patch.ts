// Per-group / per-comment patches of grade-edits.json, shared by the browser and the server (no node: imports).
import type { CommentEdit, GradeEdits, GroupEdits } from '../../grader/apply-edits';

export interface EditsPatch {
  groups?: Record<string, GroupEdits | null>;
  comments?: Record<string, CommentEdit | null>;
}

/** JSON with object keys sorted, so equal values compare equal whatever their key order. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) sorted[k] = (v as Record<string, unknown>)[k];
      return sorted;
    }
    return v;
  }) ?? 'null';
}

type Section = 'groups' | 'comments';
const SECTIONS: Section[] = ['groups', 'comments'];

function get(edits: GradeEdits, section: Section, key: string): unknown {
  const v = (edits[section] as Record<string, unknown> | undefined)?.[key];
  return v === undefined ? null : v;
}

export function diffEdits(before: GradeEdits, after: GradeEdits): { patch: EditsPatch; base: EditsPatch } | undefined {
  const patch: Record<string, Record<string, unknown>> = {};
  const base: Record<string, Record<string, unknown>> = {};
  for (const section of SECTIONS) {
    const keys = new Set([...Object.keys(before[section] ?? {}), ...Object.keys(after[section] ?? {})]);
    for (const key of keys) {
      const b = get(before, section, key);
      const a = get(after, section, key);
      if (stableJson(a) === stableJson(b)) continue;
      (patch[section] ??= {})[key] = a;
      (base[section] ??= {})[key] = b;
    }
  }
  if (!patch.groups && !patch.comments) return undefined;
  return { patch: patch as EditsPatch, base: base as EditsPatch };
}

export function mergeEditsPatch(current: GradeEdits, patch: EditsPatch, base: EditsPatch): { edits: GradeEdits } | { conflicts: EditsPatch } {
  const conflicts: Record<string, Record<string, unknown>> = {};
  for (const section of SECTIONS) {
    for (const key of Object.keys(patch[section] ?? {})) {
      const cur = get(current, section, key);
      const expected = (base[section] as Record<string, unknown> | undefined)?.[key] ?? null;
      if (stableJson(cur) !== stableJson(expected)) (conflicts[section] ??= {})[key] = cur;
    }
  }
  if (conflicts.groups || conflicts.comments) return { conflicts: conflicts as EditsPatch };

  const edits: GradeEdits = { ...current };
  for (const section of SECTIONS) {
    const changes = patch[section];
    if (!changes) continue;
    const next: Record<string, unknown> = { ...(current[section] ?? {}) };
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) delete next[key];
      else next[key] = value;
    }
    if (Object.keys(next).length) (edits as unknown as Record<string, unknown>)[section] = next;
    else delete edits[section];
  }
  return { edits };
}
