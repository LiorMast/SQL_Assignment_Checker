import AdmZip from 'adm-zip';
import fs from 'node:fs';
import path from 'node:path';

/** Folders and files that are never part of a submission. */
export const JUNK = new Set(['__macosx', '.vs', '.vscode', '.idea', '.git', 'bin', 'obj', 'node_modules', '.ds_store', 'thumbs.db', 'desktop.ini']);

export const toPosix = (p: string) => p.split(path.sep).join('/');

/** Every file under `dir`, as paths relative to it (forward slashes, sorted). */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push(toPosix(path.relative(dir, full)));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
}

export function extractZip(zipFile: string | Buffer, to: string) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of new AdmZip(zipFile).getEntries()) {
    if (entry.isDirectory) continue;
    const parts = entry.entryName.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.some((p) => p === '..' || JUNK.has(p.toLowerCase()))) continue;
    const dest = path.join(to, ...parts);
    if (!dest.startsWith(to + path.sep)) continue; // zip-slip guard
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.getData());
  }
}

/** Students sometimes zip a zip: extracts them next to the archive and removes the archive. */
export function extractNestedZips(dir: string, depth = 0) {
  if (depth > 2) return;
  for (const rel of listFiles(dir)) {
    if (!rel.toLowerCase().endsWith('.zip')) continue;
    const file = path.join(dir, rel);
    const target = file.slice(0, -'.zip'.length);
    extractZip(file, target);
    fs.rmSync(file);
    extractNestedZips(target, depth + 1);
  }
}

/** The extension a file without one should have, by magic bytes ('' when unknown). */
function sniffExtension(file: string): string {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(8);
  fs.readSync(fd, head, 0, 8, 0);
  fs.closeSync(fd);
  if (head.subarray(0, 4).toString('latin1') === '%PDF') return '.pdf';
  if (head.subarray(0, 4).toString('hex') === 'd0cf11e0') return '.doc';
  if (head.subarray(0, 2).toString('latin1') === 'PK') {
    try {
      if (new AdmZip(file).getEntry('word/document.xml')) return '.docx';
    } catch {
      /* a damaged archive stays as it is */
    }
  }
  return '';
}

/**
 * Copies the folder `dir` into `to` (skipping junk), extracts zips and names extensionless files by their
 * magic bytes. Returns the relative paths of everything now in `to`.
 */
export function unpack(dir: string, to: string): string[] {
  fs.mkdirSync(to, { recursive: true });
  fs.cpSync(dir, to, { recursive: true, dereference: true, filter: (p) => p === dir || !JUNK.has(path.basename(p).toLowerCase()) });
  extractNestedZips(to);
  for (const rel of listFiles(to)) {
    const file = path.join(to, rel);
    if (path.extname(rel) !== '') continue;
    const ext = sniffExtension(file);
    if (ext) fs.renameSync(file, file + ext);
  }
  return listFiles(to);
}

export interface Classified {
  main?: string;
  approvals: string[];
  sql: string[];
  images: string[];
  other: string[];
}

const APPROVAL = /אישור|approval/i;
const IMAGE = /\.(png|jpe?g|gif|bmp|webp|tiff?)$/i;

/** Sorts the unpacked files (paths relative to `to`, which is needed to compare sizes). Main = largest non-approval PDF, else the largest Word file. */
export function classify(files: string[], to: string): Classified {
  const size = (f: string) => fs.statSync(path.join(to, f)).size;
  const biggest = (list: string[]) => [...list].sort((a, b) => size(b) - size(a) || a.localeCompare(b))[0];
  const result: Classified = { approvals: [], sql: [], images: [], other: [] };
  const pdfs: string[] = [];
  const words: string[] = [];
  for (const f of files) {
    const base = path.basename(f);
    const ext = path.extname(base).toLowerCase();
    if (base.startsWith('~$')) result.other.push(f);
    else if (['.pdf', '.docx', '.doc'].includes(ext) && APPROVAL.test(base)) result.approvals.push(f);
    else if (ext === '.pdf') pdfs.push(f);
    else if (ext === '.docx' || ext === '.doc') words.push(f);
    else if (ext === '.sql') result.sql.push(f);
    else if (IMAGE.test(base)) result.images.push(f);
    else result.other.push(f);
  }
  result.main = pdfs.length ? biggest(pdfs) : words.length ? biggest(words) : undefined;
  // Documents that were not chosen stay visible as "other".
  result.other.push(...[...pdfs, ...words].filter((f) => f !== result.main));
  return result;
}
