import type { IncomingMessage, ServerResponse } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { exercises } from '../exercises/registry';

/** An error with an HTTP status; the server answers it as `{ error: message }` (the message is shown in the app, so Hebrew when a user can see it). */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/** A change refused because a grade, fetch or report job holds the exercise's lock. */
export const EXERCISE_BUSY = new HttpError(409, 'התרגיל בטיפול כרגע (בדיקה, הורדה או בניית דוחות). נסו שוב בעוד רגע.');

export type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>) => Promise<void> | void;

interface Route {
  method: string;
  /** Fixed segments and `:name` segments, without the trailing `*`. */
  parts: string[];
  /** The pattern ends with `*`: the rest of the path (possibly empty) goes to `params['*']`. */
  rest: boolean;
  handler: Handler;
}

/**
 * A small router: `add('GET', '/api/exercises/:ex/grades', handler)`. A `:name` segment matches one
 * path segment (decoded); a trailing `*` matches the rest of the path, decoded and joined with `/`.
 * Routes are tried in the order they were added. HEAD requests use the GET routes.
 */
export class Router {
  private readonly routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): void {
    const parts = pattern.split('/').filter(Boolean);
    const rest = parts.at(-1) === '*';
    if (rest) parts.pop();
    if (parts.includes('*')) throw new Error(`route ${pattern}: "*" is only allowed at the end`);
    this.routes.push({ method: method.toUpperCase(), parts, rest, handler });
  }

  /** Runs the matching route; false when no route has this path. A path served only by other methods is a 405. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const segments = pathSegments(req);
    const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
    let otherMethod = false;
    for (const route of this.routes) {
      const params = matchRoute(route, segments);
      if (!params) continue;
      if (route.method !== method) {
        otherMethod = true;
        continue;
      }
      await route.handler(req, res, params);
      return true;
    }
    if (otherMethod) throw new HttpError(405, 'הפעולה אינה נתמכת בכתובת זו');
    return false;
  }
}

/** The URL of a request (path and query); the host part is a placeholder. */
export function requestUrl(req: IncomingMessage): URL {
  return new URL(req.url ?? '/', 'http://localhost');
}

/** The decoded, non-empty segments of the request path (`..` segments were already resolved by the URL parser). */
function pathSegments(req: IncomingMessage): string[] {
  try {
    return requestUrl(req).pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    throw new HttpError(400, 'כתובת לא תקינה');
  }
}

function matchRoute(route: Route, segments: string[]): Record<string, string> | undefined {
  if (route.rest ? segments.length < route.parts.length : segments.length !== route.parts.length) return undefined;
  const params: Record<string, string> = {};
  for (const [i, part] of route.parts.entries()) {
    if (part.startsWith(':')) params[part.slice(1)] = segments[i];
    else if (part !== segments[i]) return undefined;
  }
  if (route.rest) params['*'] = segments.slice(route.parts.length).join('/');
  return params;
}

/** An exercise key of the registry (ex1). Anything else in a `:ex` segment is a 404. */
export function exerciseParam(value: string | undefined): string {
  if (!value || !Object.hasOwn(exercises, value)) throw new HttpError(404, 'אין תרגיל כזה');
  return value;
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

/** The request body, at most `limitBytes` (else 413). */
export function readRaw(req: IncomingMessage, limitBytes: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limitBytes) return Promise.reject(tooLarge(limitBytes));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = (error?: Error) => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
      if (error) reject(error);
      else resolve(Buffer.concat(chunks, size));
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > limitBytes) {
        // Stop reading; the error response closes the connection.
        req.pause();
        done(tooLarge(limitBytes));
      } else chunks.push(chunk);
    };
    const onEnd = () => done();
    const onError = (error: Error) => done(new HttpError(400, `קריאת הבקשה נכשלה: ${error.message}`));
    const onClose = () => {
      if (!req.complete) done(new HttpError(400, 'הבקשה הופסקה באמצע'));
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('close', onClose);
  });
}

const tooLarge = (limitBytes: number) => new HttpError(413, `הבקשה גדולה מדי (עד ${Math.round(limitBytes / 1_000_000)}MB)`);

/** A JSON body (Content-Type: application/json, else 415). */
export async function readJson<T>(req: IncomingMessage, limitBytes = 1_000_000): Promise<T> {
  if (!isJsonType(req.headers['content-type'])) throw new HttpError(415, 'גוף הבקשה צריך להיות JSON (Content-Type: application/json)');
  const raw = await readRaw(req, limitBytes);
  try {
    return JSON.parse(raw.toString('utf8')) as T;
  } catch {
    throw new HttpError(400, 'גוף הבקשה אינו JSON תקין');
  }
}

const isJsonType = (type: string | undefined) => !!type && /^\s*application\/json\s*(;|$)/i.test(type);

/**
 * Whether a Host header names this machine: localhost, an IP literal (IPv4, or IPv6 in brackets), the
 * hostname (also with `.local`), or one of `extra` (GUI_HOSTS). Any other name could be an attacker's
 * DNS name pointing at this machine (DNS rebinding), so it is refused. Case-insensitive; a port is allowed.
 */
export function isAllowedHost(host: string | undefined, extra: string[]): boolean {
  if (!host) return false;
  const value = host.trim().toLowerCase();
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(value);
  if (bracketed) return net.isIPv6(bracketed[1]);
  const plain = /^([^:\s]+)(?::\d{1,5})?$/.exec(value);
  if (!plain) return false;
  const name = plain[1];
  if (net.isIPv4(name)) return true;
  const hostname = os.hostname().toLowerCase();
  const names = new Set(['localhost', hostname, `${hostname}.local`, ...extra.map((n) => n.trim().toLowerCase()).filter(Boolean)]);
  return names.has(name);
}

/** POST/PUT/PATCH/DELETE change state; they need the X-Grader header. */
const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Body types an HTML form on another site could send without a preflight. */
const FORM_TYPES = /^\s*(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\s*(;|$)/i;

/**
 * The checks every request passes before routing: the Host header (see `isAllowedHost`); for a request
 * that changes state, the `X-Grader: 1` header and a body type no cross-site form can send. JSON bodies
 * must be `application/json` (`readJson` enforces it); raw uploads (zip, xlsx) keep their own type.
 */
export function checkRequest(req: IncomingMessage, extraHosts: string[]): HttpError | undefined {
  if (!isAllowedHost(req.headers.host, extraHosts)) {
    return new HttpError(403, `שם השרת "${req.headers.host ?? ''}" אינו מורשה. פתחו את הכתובת לפי localhost או כתובת IP, או הוסיפו את השם ל-GUI_HOSTS.`);
  }
  if (!STATE_CHANGING.has(req.method ?? '')) return undefined;
  if (req.headers['x-grader'] !== '1') return new HttpError(403, 'בקשה לשינוי נתונים חייבת לכלול את הכותרת X-Grader');
  const type = req.headers['content-type'];
  if (type && FORM_TYPES.test(type)) return new HttpError(415, `סוג התוכן ${type} אינו מתקבל`);
  return undefined;
}
