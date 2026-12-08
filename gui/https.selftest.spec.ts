import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import https from 'node:https';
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
