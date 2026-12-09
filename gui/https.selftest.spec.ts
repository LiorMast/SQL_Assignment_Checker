import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { lanUrls } from './api/settings';
import { makeDataRoot } from './test-fixtures';
import { startTestServer, type TestServer } from './test-server';

/** A GET over HTTPS that trusts only `ca`. */
function getTls(url: string, ca: Buffer): Promise<{ status: number; type: string; body: string }> {
  return new Promise((resolve, reject) => {
    https
      .get(url, { ca }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), body }));
      })
      .on('error', reject);
  });
}

/** A plain-HTTP GET that does not follow a redirect; `host` replaces the Host header. */
function getPlain(url: string, host?: string): Promise<{ status: number; location?: string }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, host ? { headers: { Host: host } } : {}, (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, location: res.headers.location });
      })
      .on('error', reject);
  });
}

test.describe('HTTPS for the tablet app', () => {
  const servers: TestServer[] = [];
  test.afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop()));
  });
  const start = async (root: string, args: string[] = []) => {
    const s = await startTestServer(root, {}, args);
    servers.push(s);
    return s;
  };

  test('with --https the API answers over HTTPS signed by the local CA', async ({}, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    const s = await start(root, ['--https']);
    expect(s.httpsUrl).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/);
    const ca = fs.readFileSync(path.join(root, '.cache/tls/ca.crt'));
    expect((await getTls(`${s.httpsUrl}/api/overview`, ca)).status).toBe(200);
    expect((await fetch(`${s.url}/api/overview`)).status).toBe(200);
  });

  test('GET /ca.crt downloads the CA over HTTP and HTTPS', async ({}, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    const s = await start(root, ['--https']);
    const ca = fs.readFileSync(path.join(root, '.cache/tls/ca.crt'));
    const plain = await fetch(`${s.url}/ca.crt`);
    expect(plain.status).toBe(200);
    expect(plain.headers.get('content-type')).toBe('application/x-x509-ca-cert');
    expect(await plain.text()).toMatch(/^-----BEGIN CERTIFICATE-----/);
    const secure = await getTls(`${s.httpsUrl}/ca.crt`, ca);
    expect(secure.status).toBe(200);
    expect(secure.type).toBe('application/x-x509-ca-cert');
    expect(secure.body).toBe(ca.toString('utf8'));
  });

  // Chrome does not upgrade an IP address typed without https://: the port answered nothing ("empty response").
  test('plain HTTP on the HTTPS port is sent to the same address over https://', async ({}, info) => {
    const s = await start(makeDataRoot(info.outputPath('data')), ['--https']);
    const plain = s.httpsUrl!.replace('https:', 'http:');
    expect(await getPlain(`${plain}/?app=1`)).toEqual({ status: 301, location: `${s.httpsUrl}/?app=1` });
    expect((await getPlain(`${plain}/`, 'evil.example')).status).toBe(403);
  });

  test('a connection to the HTTPS port that sends nothing does not hold up stopping the server', async ({}, info) => {
    const s = await startTestServer(makeDataRoot(info.outputPath('data')), {}, ['--https']);
    const socket = net.connect(Number(new URL(s.httpsUrl!).port), '127.0.0.1');
    await new Promise((resolve) => socket.once('connect', resolve));
    const started = Date.now();
    await s.stop();
    socket.destroy();
    // stop() kills the server after 5 s; a clean stop is far quicker.
    expect(Date.now() - started).toBeLessThan(4000);
  });

  test('without --https there is no HTTPS listener and no CA', async ({}, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    const s = await start(root);
    expect(s.httpsUrl).toBeUndefined();
    expect((await fetch(`${s.url}/ca.crt`)).status).toBe(404);
    expect(fs.existsSync(path.join(root, '.cache/tls'))).toBe(false);
  });

  test('lanUrls lists both kinds', () => {
    expect(lanUrls(['192.168.1.20'], 5180, 5181)).toEqual({ http: ['http://192.168.1.20:5180'], https: ['https://192.168.1.20:5181'] });
    expect(lanUrls(['192.168.1.20'], 5180).https).toEqual([]);
    // The certificate covers private addresses only: a Tailscale address is offered over HTTP, not HTTPS.
    expect(lanUrls(['192.168.1.20', '100.79.78.80'], 5180, 5181)).toEqual({
      http: ['http://192.168.1.20:5180', 'http://100.79.78.80:5180'],
      https: ['https://192.168.1.20:5181'],
    });
  });
});
