// The certificates of the GUI's HTTPS listener (the tablet app needs a secure origin on the LAN). A local CA is made
// once; the tablet trusts it after a one-time install. The server certificate is issued again on every start, for the
// machine's current addresses, so a new DHCP address needs nothing on the tablet. The CA may only vouch for private IPv4
// addresses and `localhost` (name constraints): a leaked key can't be used to impersonate any other site on the tablet.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { tlsDir } from '../grader/paths';

const execFileAsync = promisify(execFile);

export interface TlsFiles {
  key: string;
  cert: string;
  caCert: string;
}

const CA_DAYS = 3650;
const SERVER_DAYS = 365;
const NAME_CONSTRAINTS = [
  'permitted;IP:10.0.0.0/255.0.0.0',
  'permitted;IP:172.16.0.0/255.240.0.0',
  'permitted;IP:192.168.0.0/255.255.0.0',
  'permitted;IP:127.0.0.0/255.0.0.0',
  'permitted;DNS:localhost',
].join(',');
const NEW_KEY = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'];

export const caFile = () => path.join(tlsDir, 'ca.crt');

async function openssl(args: string[]): Promise<void> {
  try {
    await execFileAsync('openssl', args, { timeout: 30_000 });
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === 'ENOENT') throw new Error('openssl is not installed (needed for HTTPS with --lan)');
    throw new Error(`openssl failed: ${(e.stderr || e.message).trim().split('\n')[0]}`);
  }
}

/** Writes a key and a certificate next to their final names, then moves them in: a failed run keeps the last good pair. */
async function issue(name: string, args: string[]): Promise<void> {
  const tmp = (ext: string) => path.join(tlsDir, `${name}.${process.pid}.tmp.${ext}`);
  try {
    await openssl(['req', '-x509', ...NEW_KEY, '-keyout', tmp('key'), '-out', tmp('crt'), ...args]);
    fs.chmodSync(tmp('key'), 0o600);
    fs.renameSync(tmp('key'), path.join(tlsDir, `${name}.key`));
    fs.renameSync(tmp('crt'), path.join(tlsDir, `${name}.crt`));
  } finally {
    fs.rmSync(tmp('key'), { force: true });
    fs.rmSync(tmp('crt'), { force: true });
  }
}

/** The CA (made once) and a server certificate for `localhost`, 127.0.0.1 and `ips` (made now). */
export async function ensureTls(addresses: { ips: string[] }): Promise<TlsFiles> {
  fs.mkdirSync(tlsDir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(caFile()) || !fs.existsSync(path.join(tlsDir, 'ca.key'))) {
    await issue('ca', [
      '-days', String(CA_DAYS),
      '-subj', `/O=SQL Assignment Checker/CN=SQL Checker local CA (${os.hostname().replace(/[/=+]/g, '-')})`,
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
      '-addext', `nameConstraints=critical,${NAME_CONSTRAINTS}`,
    ]);
  }
  const ips = [...new Set(['127.0.0.1', ...addresses.ips])];
  await issue('server', [
    '-days', String(SERVER_DAYS),
    '-subj', `/CN=${addresses.ips[0] ?? 'localhost'}`,
    '-CA', caFile(),
    '-CAkey', path.join(tlsDir, 'ca.key'),
    '-addext', 'basicConstraints=critical,CA:FALSE',
    '-addext', 'keyUsage=critical,digitalSignature',
    '-addext', 'extendedKeyUsage=serverAuth',
    '-addext', `subjectAltName=${['DNS:localhost', ...ips.map((ip) => `IP:${ip}`)].join(',')}`,
  ]);
  const read = (name: string) => fs.readFileSync(path.join(tlsDir, name), 'utf8');
  return { key: read('server.key'), cert: read('server.crt'), caCert: read('ca.crt') };
}
