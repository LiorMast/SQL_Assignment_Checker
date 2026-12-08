import { expect, test } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeDataRoot, runInDataRoot } from './test-fixtures';

const text = (file: string) => execFileSync('openssl', ['x509', '-in', file, '-noout', '-text'], { encoding: 'utf8' });
const verify = (ca: string, cert: string) => spawnSync('openssl', ['verify', '-CAfile', ca, cert], { encoding: 'utf8' });
const ensure = (root: string, ips: string[]) => runInDataRoot<unknown>(root, { tls: 'gui/tls.ts' }, `await tls.ensureTls({ ips: ${JSON.stringify(ips)} }); return null;`);

test.describe('local CA and server certificate', () => {
  test('makes a CA limited to private addresses and a server certificate for the given ones', ({}, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    ensure(root, ['192.168.1.20']);
    const dir = path.join(root, '.cache/tls');
    const ca = text(path.join(dir, 'ca.crt'));
    for (const s of ['CA:TRUE', 'Permitted:', 'IP:192.168.0.0/255.255.0.0', 'IP:10.0.0.0/255.0.0.0', 'IP:172.16.0.0/255.240.0.0', 'IP:127.0.0.0/255.0.0.0', 'DNS:localhost']) {
      expect(ca).toContain(s);
    }
    const server = text(path.join(dir, 'server.crt'));
    for (const s of ['IP Address:192.168.1.20', 'IP Address:127.0.0.1', 'DNS:localhost', 'TLS Web Server Authentication', 'CA:FALSE']) {
      expect(server).toContain(s);
    }
    expect(verify(path.join(dir, 'ca.crt'), path.join(dir, 'server.crt')).stdout).toContain(': OK');
  });

  test('a second start keeps the CA and covers the new address', ({}, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    const dir = path.join(root, '.cache/tls');
    ensure(root, ['192.168.1.20']);
    const ca = fs.readFileSync(path.join(dir, 'ca.crt'));
    ensure(root, ['192.168.1.21']);
    expect(fs.readFileSync(path.join(dir, 'ca.crt')).equals(ca)).toBe(true);
    const server = text(path.join(dir, 'server.crt'));
    expect(server).toContain('IP Address:192.168.1.21');
    expect(server).not.toContain('192.168.1.20');
    expect(verify(path.join(dir, 'ca.crt'), path.join(dir, 'server.crt')).stdout).toContain(': OK');
  });

  test('with no LAN address the certificate covers localhost only', ({}, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    ensure(root, []);
    const dir = path.join(root, '.cache/tls');
    const server = text(path.join(dir, 'server.crt'));
    expect(server).toContain('IP Address:127.0.0.1');
    expect(server).toContain('DNS:localhost');
    expect(verify(path.join(dir, 'ca.crt'), path.join(dir, 'server.crt')).stdout).toContain(': OK');
  });

  test('an address outside the private ranges (e.g. Tailscale) is left out, so the certificate still verifies', ({}, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    ensure(root, ['192.168.1.20', '100.79.78.80', '172.17.0.1']);
    const dir = path.join(root, '.cache/tls');
    const server = text(path.join(dir, 'server.crt'));
    expect(server).toContain('IP Address:192.168.1.20');
    expect(server).toContain('IP Address:172.17.0.1');
    expect(server).not.toContain('100.79.78.80');
    expect(verify(path.join(dir, 'ca.crt'), path.join(dir, 'server.crt')).stdout).toContain(': OK');
  });

  test('the CA cannot vouch for other names', ({}, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    ensure(root, ['192.168.1.20']);
    const dir = path.join(root, '.cache/tls');
    const forged = info.outputPath('forged.crt');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', info.outputPath('forged.key'), '-out', forged,
      '-days', '1', '-subj', '/CN=example.com', '-CA', path.join(dir, 'ca.crt'), '-CAkey', path.join(dir, 'ca.key'),
      '-addext', 'subjectAltName=DNS:example.com', '-addext', 'basicConstraints=critical,CA:FALSE',
    ], { stdio: 'ignore' });
    const result = verify(path.join(dir, 'ca.crt'), forged);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/permitted subtree violation|name constraint/i);
  });

  test('the keys are private', ({}, info) => {
    const root = makeDataRoot(info.outputPath('data'));
    ensure(root, ['192.168.1.20']);
    for (const key of ['ca.key', 'server.key']) {
      expect(fs.statSync(path.join(root, '.cache/tls', key)).mode & 0o077).toBe(0);
    }
  });
});
