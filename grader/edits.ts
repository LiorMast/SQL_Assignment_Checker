import fs from 'node:fs';
import path from 'node:path';
import { editsProblem, type GradeEdits } from './apply-edits';
import { writeFileAtomic } from './files';
import { editsFile, ROOT } from './paths';

export * from './apply-edits';

/** The exercise's hand edits; undefined when there are none. Throws on a file that can't be used. */
export function loadEdits(exercise: string): GradeEdits | undefined {
  const file = editsFile(exercise);
  if (!fs.existsSync(file)) return undefined;
  const name = path.relative(ROOT, file);
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (error) {
    throw new Error(`${name} is not valid JSON: ${error instanceof Error ? error.message : error}`);
  }
  const problem = editsProblem(data);
  if (problem) throw new Error(`${name}: ${problem}`);
  return data as GradeEdits;
}

/** Validates and saves the exercise's hand edits (2-space JSON, atomically). Throws on a problem. */
export function saveEdits(exercise: string, edits: GradeEdits): void {
  const problem = editsProblem(edits);
  if (problem) throw new Error(`grade edits: ${problem}`);
  writeFileAtomic(editsFile(exercise), `${JSON.stringify(edits, null, 2)}\n`);
}
