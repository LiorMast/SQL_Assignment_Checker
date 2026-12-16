import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../grader/paths';
import { MIRROR_ENV } from '../tools/moodle-local/live';
import { mirrorEnv, type MirrorEnv } from '../tools/moodle-local/mirror';
import { buildClient } from './bundle';
import { registerDocApi } from './api/doc';
import { registerFocusApi } from './api/focus';
import { registerTabletApi } from './api/tablet';
import { registerGradesApi } from './api/grades';
import { registerJobsApi } from './api/jobs';
import { registerMoodleApi } from './api/moodle';
import { registerOverviewApi } from './api/overview';
import { registerSettingsApi } from './api/settings';
import { registerStudentsApi } from './api/students';
import { registerSubmissionsApi } from './api/submissions';
import { EventHub, watchFiles } from './events';
import { registerFileRoutes, serveFile } from './files';
import { checkRequest, HttpError, Router, sendJson } from './http';
import { JobRunner } from './jobs';
import { mirrorProxy, mirrorUrlFor } from './mirror-proxy';
import { Rebuilder } from './rebuild';
import { caFile, ensureTls, isPrivateIPv4, NO_CA } from './tls';

/**
 * The control panel's server (`npm run gui`): the shell page, the client bundle, the JSON API and
 * the data files. Every request passes `checkRequest` (Host header, X-Grader on changes) before routing.
 */

const PUBLIC = path.join(ROOT, 'gui', 'public');
export const DEFAULT_PORT = 5180;

/** What the route modules share (`registerXxxApi(router, ctx)`). */
export interface AppContext {
  /** `--dev`: the client bundle is rebuilt on every request for /app.js. */
  dev: boolean;
  /** The client bundle (built once at startup, or per call with `dev`). */
  client(): Promise<string>;
  /** The change-event stream open pages listen to. */
  hub: EventHub;
}

const ICONS = new Set(['icon-192.png', 'icon-512.png', 'maskable-512.png']);

function registerShellRoutes(router: Router, ctx: AppContext): void {
  // The app may frame its own pages (the PDF viewer), but no other site may frame the app.
  router.add('GET', '/', (_req, res) => serveFile(res, path.join(PUBLIC, 'index.html'), { csp: "frame-ancestors 'self'" }));
  router.add('GET', '/app.css', (_req, res) => serveFile(res, path.join(PUBLIC, 'app.css')));
  // The tablet app's shell (gui/client/app-mode.ts).
  router.add('GET', '/manifest.webmanifest', (_req, res) => serveFile(res, path.join(PUBLIC, 'manifest.webmanifest'), { type: 'application/manifest+json' }));
  router.add('GET', '/sw.js', (_req, res) => serveFile(res, path.join(PUBLIC, 'sw.js'), { type: 'text/javascript; charset=utf-8' }));
  router.add('GET', '/icons/:file', (_req, res, { file }) => {
    if (!ICONS.has(file)) throw new HttpError(404, 'הקובץ לא נמצא');
    serveFile(res, path.join(PUBLIC, 'icons', file));
  });
  // The local CA, for the tablet's one-time install (also over plain HTTP: it isn't trusted yet).
  router.add('GET', '/ca.crt', (_req, res) => {
    if (!fs.existsSync(caFile())) throw new HttpError(404, NO_CA);
    serveFile(res, caFile(), { type: 'application/x-x509-ca-cert', download: 'sql-checker-ca.crt' });
  });
  router.add('GET', '/app.js', async (_req, res) => {
    const code = await ctx.client();
    res.writeHead(200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Content-Length': Buffer.byteLength(code),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(code);
  });
}

/** Extra host names allowed in the Host header (GUI_HOSTS, comma-separated). */
const guiHosts = () => (process.env.GUI_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);

/** The local Moodle mirror's URL and teacher login; undefined when there is no mirror yet. GRADER_MIRROR_ENV: the test server's own file. */
function localMirror(): MirrorEnv | undefined {
  try {
    return mirrorEnv(process.env.GRADER_MIRROR_ENV || MIRROR_ENV);
  } catch {
    return undefined;
  }
}

/** The server's request listener: the request checks, the router, and errors answered as JSON. */
export function requestHandler(router: Router, extraHosts: string[]): http.RequestListener {
  return (req, res) => void handleRequest(router, extraHosts, req, res);
}

async function handleRequest(router: Router, extraHosts: string[], req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const refused = checkRequest(req, extraHosts);
    if (refused) throw refused;
    // No CORS: a preflight is refused, so other sites can't send the X-Grader header.
    if (req.method === 'OPTIONS') throw new HttpError(405, 'OPTIONS אינו נתמך');
    if (!(await router.handle(req, res))) throw new HttpError(404, 'הכתובת לא נמצאה');
  } catch (error) {
    sendError(req, res, error);
  }
}

function sendError(req: IncomingMessage, res: ServerResponse, error: unknown): void {
  if (!(error instanceof HttpError)) console.error(`${req.method} ${req.url} failed:`, error);
  if (res.headersSent) {
    res.destroy();
    return;
  }
  // A body that wasn't read (refused, or too large) is not drained: the connection is closed instead.
  if (!req.complete) res.setHeader('Connection', 'close');
  if (error instanceof HttpError) sendJson(res, error.status, { error: error.message });
  // Anything else may carry file paths or build output: it was logged above and is never sent.
  else sendJson(res, 500, { error: 'internal error' });
}

/** Answers a plain-HTTP request on the HTTPS port: after the usual request checks, the same address over https://. */
function redirectToHttps(extraHosts: string[]): http.RequestListener {
  return (req, res) => {
    const refused = checkRequest(req, extraHosts);
    if (refused) return sendError(req, res, refused);
    res.writeHead(301, { Location: `https://${req.headers.host}${req.url ?? '/'}` }).end();
  };
}

/**
 * The tablet's port. A connection goes by its first byte: a TLS handshake record (22) to `secure`, anything else (an
 * address typed without https://, which Chrome does not upgrade for an IP address) to `plain`, instead of a dropped
 * connection ("empty response"). `destroyAll` ends every connection, also one that never sent a byte (a preconnect).
 */
function tlsFront(secure: https.Server, plain: http.Server): { server: net.Server; destroyAll(): void } {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.once('data', (first) => {
      socket.pause();
      socket.unshift(first);
      (first[0] === 22 ? secure : plain).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
  });
  return { server, destroyAll: () => sockets.forEach((socket) => socket.destroy()) };
}

/** The URL to print for a listening address: `localhost` for the wildcard addresses. */
function displayHost(host: string): string {
  if (host === '0.0.0.0' || host === '::' || host === '') return 'localhost';
  return host.includes(':') ? `[${host}]` : host;
}

/** Listens; resolves with the bound port, rejects on a listen error (EADDRINUSE). */
function listen(server: net.Server, port: number, host: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

/**
 * The GUI server: HTTP on `host:port`, and with `https` also HTTPS on `host:port+1` (any free port when `port` is 0)
 * for the tablet app, with a certificate from the local CA (gui/tls.ts). On the LAN (any host but 127.0.0.1) also the
 * local Moodle mirror on `host:port+2` (gui/mirror-proxy.ts), for viewing a dry run from another device.
 */
export async function startServer(opts: { port: number; host: string; dev?: boolean; https?: boolean }): Promise<{ url: string; httpsUrl?: string; mirrorPort?: number; close(): Promise<void> }> {
  const dev = !!opts.dev;
  // Built before listening, so a broken client fails the start instead of the first page load.
  const built = dev ? undefined : await buildClient();
  const hub = new EventHub();
  const ctx: AppContext = { dev, client: dev ? buildClient : async () => built!, hub };
  const runner = new JobRunner(hub);
  const rebuilder = new Rebuilder(hub);
  const router = new Router();
  registerShellRoutes(router, ctx);
  let boundPort = opts.port;
  let boundHttpsPort: number | undefined;
  let boundMirrorPort: number | undefined;
  const lan = opts.host !== '127.0.0.1';
  registerOverviewApi(router, hub);
  registerSettingsApi(router, { port: () => boundPort, httpsPort: () => boundHttpsPort, lan });
  registerJobsApi(router, runner);
  registerGradesApi(router, hub, rebuilder);
  registerSubmissionsApi(router, rebuilder);
  registerDocApi(router, hub);
  registerFocusApi(router, hub);
  registerTabletApi(router, hub);
  registerMoodleApi(router, {
    mirror: (host) => {
      const env = localMirror();
      return env ? { url: mirrorUrlFor(host, boundMirrorPort, env.url), username: env.username, password: env.password } : null;
    },
  });
  registerStudentsApi(router);
  registerFileRoutes(router);
  const stopWatching = watchFiles(hub);

  const extraHosts = guiHosts();
  const handler = requestHandler(router, extraHosts);
  // Made before listening, so a missing or failing openssl fails the start with its message.
  const tls = opts.https ? await ensureTls({ ips: lanIPv4() }) : undefined;
  const main = http.createServer(handler);
  boundPort = await listen(main, opts.port, opts.host);
  const front = tls ? tlsFront(https.createServer({ key: tls.key, cert: tls.cert }, handler), http.createServer(redirectToHttps(extraHosts))) : undefined;
  if (front) boundHttpsPort = await listen(front.server, opts.port ? opts.port + 1 : 0, opts.host);
  const proxy = lan ? http.createServer(mirrorProxy({ upstream: () => localMirror()?.url, extraHosts })) : undefined;
  if (proxy) boundMirrorPort = await listen(proxy, opts.port ? opts.port + 2 : 0, opts.host);
  return {
    url: `http://${displayHost(opts.host)}:${boundPort}`,
    ...(boundHttpsPort === undefined ? {} : { httpsUrl: `https://${displayHost(opts.host)}:${boundHttpsPort}` }),
    ...(boundMirrorPort === undefined ? {} : { mirrorPort: boundMirrorPort }),
    close: async () => {
      stopWatching();
      rebuilder.close();
      // A running step is stopped with the server.
      await runner.close();
      hub.close();
      const closed = [main, ...(front ? [front.server] : []), ...(proxy ? [proxy] : [])].map(
        (server) => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
      );
      // Long-lived connections (keep-alive, event streams) would keep close() waiting.
      main.closeAllConnections();
      proxy?.closeAllConnections();
      front?.destroyAll();
      await Promise.all(closed);
    },
  };
}

/** The machine's non-internal IPv4 addresses. */
export function lanIPv4(): string[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a): a is os.NetworkInterfaceInfo => !!a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
}

function readProcVersion(): string {
  try {
    return fs.readFileSync('/proc/version', 'utf8');
  } catch {
    return '';
  }
}

/** 172.16.0.0/12: the range WSL2's NAT network uses. */
const inWslNatRange = (ip: string) => {
  const [a, b] = ip.split('.').map(Number);
  return a === 172 && b >= 16 && b <= 31;
};

/** WSL2 in NAT mode: the kernel is Microsoft's and every LAN address is in WSL's private range, so the LAN can't reach us. */
export function isWslNat(procVersion = readProcVersion(), ips = lanIPv4()): boolean {
  return /microsoft/i.test(procVersion) && ips.length > 0 && ips.every(inWslNatRange);
}

/** The one-time Windows steps that let LAN devices reach the server, or undefined when they aren't needed. */
export function wslNatHint(procVersion: string, ips: string[], port: number): string | undefined {
  if (!isWslNat(procVersion, ips)) return undefined;
  return [
    'WSL2 runs in NAT mode, so other devices on the LAN cannot reach this server yet. Once, on Windows:',
    '  1. Put these lines in %UserProfile%\\.wslconfig (create the file if needed):',
    '       [wsl2]',
    '       networkingMode=mirrored',
    '  2. Run "wsl --shutdown" in Windows, then open WSL again and restart "npm run gui".',
    '  3. Allow the port through the firewall, in an admin PowerShell:',
    `       New-NetFirewallRule -DisplayName "SQL Checker GUI" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow`,
    '  Details: see the Windows networking notes for WSL2 mirrored mode.',
  ].join('\n');
}

const USAGE = 'usage: npm run gui -- [--port N] [--lan] [--https] [--dev]';

/**
 * `--port N` (else GUI_PORT, else 5180), `--lan` (every address, not only 127.0.0.1: the GUI has no login, so anyone on
 * the network could read the students' data and edit grades; it implies `--https`), `--https` (also HTTPS on port+1, for
 * the tablet app), `--dev` (rebuild the client per request).
 */
export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): { port: number; host: string; dev: boolean; https: boolean } {
  let port: string | undefined;
  let lan = false;
  let secure = false;
  let dev = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--lan') lan = true;
    else if (arg === '--https') secure = true;
    else if (arg === '--dev') dev = true;
    else if (arg === '--port') port = argv[++i];
    else if (arg.startsWith('--port=')) port = arg.slice('--port='.length);
    else throw new Error(`unknown option ${arg}`);
  }
  const value = port ?? env.GUI_PORT ?? String(DEFAULT_PORT);
  const n = Number(value);
  if (!/^\d+$/.test(value) || n > 65535) throw new Error(`invalid port "${value}"`);
  return { port: n, host: lan ? '0.0.0.0' : '127.0.0.1', dev, https: lan || secure };
}

async function main(): Promise<void> {
  let options: ReturnType<typeof parseArgs>;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    process.exit(1);
  }
  let url: string;
  let httpsUrl: string | undefined;
  let mirrorPort: number | undefined;
  let close: () => Promise<void>;
  try {
    ({ url, httpsUrl, mirrorPort, close } = await startServer(options));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const ports = [options.port, ...(options.https ? [options.port + 1] : []), ...(options.host !== '127.0.0.1' ? [options.port + 2] : [])].join(' or ');
    if (code === 'EADDRINUSE') console.error(`Port ${ports} is in use (another checker on 5170 uses its own port). Pick another with --port or GUI_PORT.`);
    else console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  // Ctrl-C (or a kill) stops a running step with the server instead of leaving it behind.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void close().finally(() => process.exit(0)));
  }
  const port = Number(new URL(url).port);
  console.log(`GUI listening on ${url}`);
  if (httpsUrl) console.log(`GUI listening on ${httpsUrl} (tablet app)`);
  if (options.dev) console.log('  dev mode: the client is rebuilt on every load of /app.js');
  if (options.host !== '127.0.0.1') {
    console.warn('Warning: --lan exposes student data and grade editing to everyone on this network.');
    const ips = lanIPv4();
    for (const ip of ips) console.log(`  on the LAN: http://${ip}:${port} (PC)`);
    if (httpsUrl) {
      const httpsPort = Number(new URL(httpsUrl).port);
      const covered = ips.filter(isPrivateIPv4);
      for (const ip of covered) console.log(`  on the LAN: https://${ip}:${httpsPort} (tablet app)`);
      if (covered[0]) console.log(`  tablet: install the certificate once from http://${covered[0]}:${port}/ca.crt (or the settings page)`);
    }
    if (mirrorPort !== undefined) for (const ip of ips) console.log(`  on the LAN: http://${ip}:${mirrorPort} (local Moodle, for viewing a dry run)`);
    const hint = wslNatHint(readProcVersion(), ips, port);
    if (hint) console.log(hint);
  }
}

if (require.main === module) void main();
