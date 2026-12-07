import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { resultsDir, workDir } from '../grader/paths';
import { exerciseParam, HttpError, type Router } from './http';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export const contentType = (file: string) => MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

/**
 * `rel` (a URL path, `/` separated) joined under `root`; undefined when it could leave the root:
 * a `..` segment, an absolute or drive path, or a NUL byte. Backslashes count as separators.
 */
export function safeJoin(root: string, rel: string): string | undefined {
  if (rel.includes('\0')) return undefined;
  const normal = rel.replace(/\\/g, '/');
  if (normal.startsWith('/') || /^[a-zA-Z]:/.test(normal) || path.isAbsolute(rel)) return undefined;
  if (normal.split('/').includes('..')) return undefined;
  const base = path.resolve(root);
  const full = path.resolve(base, normal);
  return full === base || full.startsWith(base + path.sep) ? full : undefined;
}

/**
 * Sends a file (404 when it isn't a file). The type comes from the extension unless given; every file
 * gets `nosniff`. `csp` sets a Content-Security-Policy; `download`
 * makes the browser save it under that name.
 */
export function serveFile(res: ServerResponse, file: string, opts: { csp?: string; type?: string; download?: string } = {}): void {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new HttpError(404, 'הקובץ לא נמצא');
  }
  if (!stat.isFile()) throw new HttpError(404, 'הקובץ לא נמצא');
  const headers: Record<string, string | number> = {
    'Content-Type': opts.type ?? contentType(file),
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  if (opts.csp) headers['Content-Security-Policy'] = opts.csp;
  if (opts.download) headers['Content-Disposition'] = attachment(opts.download);
  res.writeHead(200, headers);
  if (res.req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file);
  // pipeline closes the file when the download is aborted (a plain pipe would leave it open).
  pipeline(stream, res, () => {});
}

/** Content-Disposition for a download: an ASCII fallback name plus the real (e.g. Hebrew) name. */
function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Serves `rel` from under `root` (404 when it escapes the root, also through a symbolic link, or
 * doesn't exist). The routes that serve data folders use this.
 */
export function serveFrom(res: ServerResponse, root: string, rel: string, opts?: Parameters<typeof serveFile>[2]): void {
  const file = safeJoin(root, rel);
  if (!file) throw new HttpError(404, 'הקובץ לא נמצא');
  let real: string;
  let realRoot: string;
  try {
    real = fs.realpathSync(file);
    realRoot = fs.realpathSync(root);
  } catch {
    throw new HttpError(404, 'הקובץ לא נמצא');
  }
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new HttpError(404, 'הקובץ לא נמצא');
  serveFile(res, real, opts);
}

/** Student ids in `.work/<ex>/<id>/`: a Moodle submission id, or `m` plus digits for a hand-added one. */
export const SUBMISSION_ID = /^m?\d{3,9}$/;

const IMAGE_TYPES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const TEXT_TYPES = new Set(['.json', '.txt', '.sql', '.csv', '.md', '.log']);

/**
 * How a file of a student's work folder is sent. Students' files are untrusted and share the app's origin:
 * only PDFs and images show inline, text-like files as plain text, and everything else (HTML, SVG, Word...) is a download.
 */
function workFileOptions(file: string): NonNullable<Parameters<typeof serveFile>[2]> {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.pdf' || IMAGE_TYPES.has(ext)) return {};
  if (TEXT_TYPES.has(ext)) return { type: 'text/plain; charset=utf-8' };
  return { type: 'application/octet-stream', download: path.basename(file) };
}

/** Read-only file routes over the data folders: `results/<ex>/` and the prepared copies `.work/<ex>/<id>/`. */
export function registerFileRoutes(router: Router): void {
  router.add('GET', '/files/results/:ex/*', (_req, res, params) => {
    serveFrom(res, resultsDir(exerciseParam(params.ex)), params['*']);
  });
  router.add('GET', '/files/work/:ex/:id/*', (_req, res, params) => {
    const ex = exerciseParam(params.ex);
    if (!SUBMISSION_ID.test(params.id)) throw new HttpError(404, 'אין הגשה כזו');
    const rel = params['*'];
    serveFrom(res, path.join(workDir(ex), params.id), rel, workFileOptions(rel));
  });
}
