import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { isAllowedHost } from './http';

/**
 * The local Moodle mirror (tools/moodle-local/) for the other devices on the network, while the GUI runs with --lan.
 * The mirror listens on 127.0.0.1 only and its wwwroot is that address, so each request is sent on to it as if it came
 * from this PC, and what comes back (Location, and the text of pages, styles, scripts and JSON) gets the address the
 * device used instead of the mirror's. Files (PDFs, images, fonts) pass as they are.
 */

/** Bodies that may hold the mirror's address. */
const TEXT = /^\s*(text\/|application\/([\w.-]+\+)?(javascript|x-javascript|json|xml)\b)/i;
/** Headers that belong to one connection, not to the request. */
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);

/**
 * A host (`127.0.0.1:8085`) as Moodle writes it in an address: plain, which covers every escaping of the slashes before
 * it (JSON once, `http:\/\/`, or twice, as in a JSON string inside a web service's JSON), and URL-encoded. Both sides
 * are plain http, so the host is all that differs.
 */
const forms = (host: string) => [host, encodeURIComponent(host)];

/** Writes every form of the host `from` as the same form of `to`. */
function replacer(from: string, to: string): (text: string) => string {
  const pairs = forms(from).map((f, i) => [f, forms(to)[i]] as const);
  return (text) => pairs.reduce((s, [a, b]) => s.replaceAll(a, b), text);
}

function refuse(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(message);
}

/**
 * The proxy's request listener. `upstream()` is the mirror's URL (read per request, so a rebuilt mirror is used),
 * undefined when there is no mirror yet. Only the Host header is checked (`isAllowedHost`): the mirror's own forms
 * post without the GUI's X-Grader header, and the mirror has its own login.
 */
export function mirrorProxy(opts: { upstream: () => string | undefined; extraHosts: string[] }): http.RequestListener {
  return (req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host;
    if (!isAllowedHost(host, opts.extraHosts)) return refuse(res, 403, `שם השרת "${host ?? ''}" אינו מורשה. פתחו את המודל המקומי לפי כתובת ה-IP של המחשב.`);
    const base = opts.upstream();
    if (!base) return refuse(res, 502, 'אין עדיין מודל מקומי: הריצו קודם הרצת ניסיון בלשונית מודל.');
    const up = new URL(base);
    const toUpstream = replacer(host!, up.host);
    const toMine = replacer(up.host, host!);

    const headers: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      // No accept-encoding: text comes back uncompressed, so the address in it can be replaced.
      if (value === undefined || HOP.has(name) || name === 'host' || name === 'accept-encoding') continue;
      headers[name] = name === 'referer' || name === 'origin' ? toUpstream(String(value)) : value;
    }
    headers.host = up.host;

    const forward = http.request({ hostname: up.hostname, port: up.port || 80, method: req.method, path: toUpstream(req.url ?? '/'), headers }, (answer) => {
      const out: http.OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(answer.headers)) {
        if (value === undefined || HOP.has(name)) continue;
        out[name] = name === 'location' ? toMine(String(value)) : value;
      }
      const status = answer.statusCode ?? 502;
      const text = TEXT.test(String(answer.headers['content-type'] ?? '')) && (answer.headers['content-encoding'] ?? 'identity') === 'identity';
      if (!text || req.method === 'HEAD') {
        if (text) delete out['content-length'];
        res.writeHead(status, out);
        answer.pipe(res);
        return;
      }
      const chunks: Buffer[] = [];
      answer.on('data', (chunk: Buffer) => chunks.push(chunk));
      answer.on('end', () => {
        const body = Buffer.from(toMine(Buffer.concat(chunks).toString('utf8')), 'utf8');
        out['content-length'] = String(body.length);
        res.writeHead(status, out);
        res.end(body);
      });
      answer.on('error', () => res.destroy());
    });
    forward.on('error', () => {
      if (res.headersSent) res.destroy();
      else refuse(res, 502, 'המודל המקומי אינו זמין כרגע: הריצו הרצת ניסיון בלשונית מודל, והיא תפעיל אותו.');
    });
    req.pipe(forward);
  };
}

/**
 * The mirror's address for a device that reached the GUI with the Host header `hostHeader`: the mirror's own on this
 * PC (127.0.0.1, localhost, or no proxy), else the proxy's at the host name the device used.
 */
export function mirrorUrlFor(hostHeader: string | undefined, proxyPort: number | undefined, mirrorUrl: string): string {
  let hostname = '';
  try {
    hostname = new URL(`http://${hostHeader ?? ''}`).hostname;
  } catch {
    // not a host: the mirror's own address below
  }
  if (proxyPort === undefined || !hostname || hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]') return mirrorUrl;
  return `http://${hostname}:${proxyPort}`;
}
