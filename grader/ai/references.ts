import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../files';
import { cacheDir, ROOT } from '../paths';
import { convertToPdf } from '../prepare/pdf';

/** Copies of an AI task's reference files in one folder, the only folder of the exercise the task reads. */
export interface References {
  dir: string;
  files: string[];
  /** The names of the reference files that are missing: the AI works without them. */
  missing: string[];
}

const WORD = /\.(docx?|odt|rtf)$/i;

/**
 * A Word document as PDF, converted once per content: libreoffice stamps every PDF it writes with the time, so a
 * fresh conversion would change the AI's cache key on every run.
 */
async function asPdf(ex: string, source: string): Promise<string> {
  const file = path.join(cacheDir, 'ai', ex, 'converted', `${sha256(fs.readFileSync(source)).slice(0, 16)}.pdf`);
  if (fs.existsSync(file)) return file;
  const out = await convertToPdf(source, path.join(path.dirname(file), 'tmp'));
  fs.renameSync(out, file);
  return file;
}

/**
 * Fresh copies of `references` (name → source) in .cache/ai/<ex>/<folder>/: exercises/<ex>/ holds every student's
 * submission and the worksheets, so it is never given to the AI. A Word source of a `.pdf` name is converted. A
 * missing source, or one that fails to convert, is listed in `missing` with a warning.
 */
export async function copyReferences(ex: string, folder: string, references: Record<string, string>): Promise<References> {
  const dir = path.join(cacheDir, 'ai', ex, folder);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  const missing: string[] = [];
  for (const [name, source] of Object.entries(references)) {
    let from = source;
    try {
      if (!fs.existsSync(source)) throw new Error('missing');
      if (name.endsWith('.pdf') && WORD.test(source)) from = await asPdf(ex, source);
    } catch (error) {
      console.warn(`  ! ${path.relative(ROOT, source)}: ${error instanceof Error ? error.message : error}; the AI works without it`);
      missing.push(name);
      continue;
    }
    fs.copyFileSync(from, path.join(dir, name));
    files.push(path.join(dir, name));
  }
  return { dir, files, missing };
}
