import { test, expect } from '@playwright/test';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { mirrorProxy, mirrorUrlFor } from './mirror-proxy';

/** The address a device on the LAN uses for the proxy. */
const DEVICE = '192.168.1.20:5182';
const PUBLIC = `http://${DEVICE}`;

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** A request with a Host header of our choosing (fetch doesn't let you set Host). */
function send(port: number, path: string, opts: { host?: string; method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: { Host: opts.host ?? DEVICE, ...opts.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

const close = (server: http.Server) => new Promise<void>((resolve) => server.close(() => resolve()));

test.describe('mirror proxy', () => {
  test.describe.configure({ mode: 'default' });
  let mirror: http.Server;
  let proxy: http.Server;
  let origin: string;
  let proxyPort: number;
  /** What the fake mirror last received. */
  let seen: { headers: http.IncomingHttpHeaders; url: string; body: string } | undefined;
  /** A file whose bytes hold the mirror's address: it must arrive unchanged. */
  let pdf: Buffer;

  test.beforeAll(async () => {
    mirror = http.createServer((req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen = { headers: req.headers, url: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') };
        const path = (req.url ?? '').split('?')[0];
        if (path === '/page') {
          // Plain, JSON-escaped, escaped twice (a JSON string inside JSON, as Moodle's course index comes) and URL-encoded.
          const html = `<a href="${origin}/mod/assign/view.php?id=1">x</a><script>M.cfg={"wwwroot":"${origin.replaceAll('/', '\\/')}"};s="${origin.replaceAll('/', '\\\\\\/')}"</script><a href="/login?wantsurl=${encodeURIComponent(`${origin}/x`)}">y</a>`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Set-Cookie': ['MoodleSession=abc; path=/', 'MOODLEID1_=x; path=/'] });
          res.end(html);
        } else if (path === '/styles.css') {
          res.writeHead(200, { 'Content-Type': 'text/css' });
          res.end(`a{background:url(${origin}/theme/image.php/x)}`);
        } else if (path === '/redirect') {
          res.writeHead(303, { Location: `${origin}/login/index.php` });
          res.end();
        } else if (path === '/file.pdf') {
          res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length });
          res.end(pdf);
        } else if (path === '/zipped') {
          const gz = zlib.gzipSync(`${origin}/x`);
          res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
          res.end(gz);
        } else {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('ok');
        }
      });
    });
    const mirrorPort = await listen(mirror);
    origin = `http://127.0.0.1:${mirrorPort}`;
    pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(origin), Buffer.from([0, 255, 1, 254])]);
    proxy = http.createServer(mirrorProxy({ upstream: () => origin, extraHosts: [] }));
    proxyPort = await listen(proxy);
  });
  test.afterAll(async () => {
    await Promise.all([proxy && close(proxy), mirror && close(mirror)]);
  });

  test("pages, styles and redirects get the device's address in every form", async () => {
    const page = await send(proxyPort, '/page');
    expect(page.status).toBe(200);
    const html = page.body.toString('utf8');
    expect(html).toContain(`href="${PUBLIC}/mod/assign/view.php?id=1"`);
    expect(html).toContain(`"wwwroot":"${PUBLIC.replaceAll('/', '\\/')}"`);
    expect(html).toContain(`s="${PUBLIC.replaceAll('/', '\\\\\\/')}"`);
    expect(html).toContain(`wantsurl=${encodeURIComponent(`${PUBLIC}/x`)}`);
    expect(html).not.toContain('127.0.0.1');
    expect(Number(page.headers['content-length'])).toBe(page.body.length);
    expect(page.headers['set-cookie']).toEqual(['MoodleSession=abc; path=/', 'MOODLEID1_=x; path=/']);

    expect((await send(proxyPort, '/styles.css')).body.toString('utf8')).toBe(`a{background:url(${PUBLIC}/theme/image.php/x)}`);
    const moved = await send(proxyPort, '/redirect');
    expect(moved.status).toBe(303);
    expect(moved.headers.location).toBe(`${PUBLIC}/login/index.php`);
  });

  test('files and compressed bodies pass as they are', async () => {
    const file = await send(proxyPort, '/file.pdf');
    expect(file.status).toBe(200);
    expect(file.body.equals(pdf)).toBe(true);
    const zipped = await send(proxyPort, '/zipped');
    expect(zlib.gunzipSync(zipped.body).toString('utf8')).toBe(`${origin}/x`);
  });

  test('the mirror is asked as if from this PC, with the body as sent', async () => {
    const answer = await send(proxyPort, `/login/index.php?wantsurl=${encodeURIComponent(`${PUBLIC}/my/`)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: `${PUBLIC}/login/index.php`, Origin: PUBLIC, 'Accept-Encoding': 'gzip' },
      body: 'username=teacher&logintoken=t',
    });
    expect(answer.status).toBe(200);
    expect(seen!.headers.host).toBe(new URL(origin).host);
    expect(seen!.url).toBe(`/login/index.php?wantsurl=${encodeURIComponent(`${origin}/my/`)}`);
    expect(seen!.headers.referer).toBe(`${origin}/login/index.php`);
    expect(seen!.headers.origin).toBe(origin);
    expect(seen!.headers['accept-encoding']).toBeUndefined();
    expect(seen!.body).toBe('username=teacher&logintoken=t');
  });

  test('a foreign Host is refused before the mirror is asked', async () => {
    seen = undefined;
    const answer = await send(proxyPort, '/page', { host: 'evil.example.com' });
    expect(answer.status).toBe(403);
    expect(answer.body.toString('utf8')).toMatch(/[֐-׿]/);
    expect(seen).toBeUndefined();
  });

  test('no mirror, or a mirror that is down, is a 502 in Hebrew', async () => {
    const none = http.createServer(mirrorProxy({ upstream: () => undefined, extraHosts: [] }));
    const down = http.createServer(mirrorProxy({ upstream: () => 'http://127.0.0.1:1', extraHosts: [] }));
    try {
      for (const server of [none, down]) {
        const answer = await send(await listen(server), '/');
        expect(answer.status).toBe(502);
        expect(answer.body.toString('utf8')).toMatch(/[֐-׿]/);
      }
    } finally {
      await Promise.all([close(none), close(down)]);
    }
  });
});

test('mirrorUrlFor: the mirror on this PC, the proxy for another device', () => {
  const own = 'http://127.0.0.1:8085';
  expect(mirrorUrlFor('127.0.0.1:5180', 5182, own)).toBe(own);
  expect(mirrorUrlFor('localhost:5181', 5182, own)).toBe(own);
  expect(mirrorUrlFor('[::1]:5180', 5182, own)).toBe(own);
  expect(mirrorUrlFor(undefined, 5182, own)).toBe(own);
  expect(mirrorUrlFor('192.168.1.20:5181', 5182, own)).toBe('http://192.168.1.20:5182');
  expect(mirrorUrlFor('grader-pc.local:5180', 5182, own)).toBe('http://grader-pc.local:5182');
  // Without --lan there is no proxy: the mirror's own address.
  expect(mirrorUrlFor('192.168.1.20:5180', undefined, own)).toBe(own);
});
