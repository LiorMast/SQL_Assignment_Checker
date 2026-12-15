// A query exercise's comments are the same few kinds for every question (missing, failed to run, wrong logic…).
// The exercise writes each kind's text and points literally in its comments/vN.ts, so a published version stays frozen.
import type { CommentDef } from '../comments';
import type { QueryQuestion } from './types';

export interface KindDef {
  text: string;
  /** Points per question; 'question' is all of its points (an unanswered question). */
  points: number | 'question';
  by: 'auto' | 'ai';
}

/** A question's comment key: Q2_MISSING, Q5_NO_OUTER_JOIN. */
export const questionComment = (section: string, kind: string): string => `${section}_${kind}`.toUpperCase().replace(/-/g, '_');

/**
 * One comment per question (section) and kind, question by question. A question with parts (Q1's א/ב/ג) counts its
 * comments per part: an unanswered part costs its share of the question, and together they cost at most the question.
 */
export function perQuestion(
  questions: QueryQuestion[],
  sections: Record<string, { title: string; points: number }>,
  kinds: Record<string, KindDef>,
): Record<string, CommentDef> {
  const defs: Record<string, CommentDef> = {};
  for (const [section, { title, points: total }] of Object.entries(sections)) {
    const parts = questions.filter((q) => q.section === section).length;
    if (!parts) continue;
    for (const [kind, { text, points, by }] of Object.entries(kinds)) {
      const each = points === 'question' ? Math.ceil(total / parts) : points;
      defs[questionComment(section, kind)] = {
        text: `${title} – ${text}`,
        points: each,
        ...(parts > 1 && { perUnit: true, max: Math.min(each * parts, total) }),
        section,
        by,
      };
    }
  }
  return defs;
}
