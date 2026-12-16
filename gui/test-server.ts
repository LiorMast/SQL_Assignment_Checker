import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT } from '../grader/paths';

export interface TestServer {
  /** http://127.0.0.1:<port> */
  url: string;
  /** https://127.0.0.1:<port>, when started with `--https`. */
  httpsUrl?: string;
  stop(): Promise<void>;
}

const READY = /GUI listening on (http:\/\/127\.0\.0\.1:\d+)/;
const READY_HTTPS = /GUI listening on (https:\/\/127\.0\.0\.1:\d+) \(tablet app\)/;

/**
 * Starts `gui/server.ts --port 0` (127.0.0.1 only) in a child process whose data folders are `dataRoot`
 * (GRADER_DATA_ROOT), so a test never reads or writes the real data; the local Moodle's login is read from
 * `<dataRoot>/mirror.env` (GRADER_MIRROR_ENV), never the real mirror's. Resolves with its URL once it
 * prints the "GUI listening on" line. The child's stderr goes to the test's stderr. `env` adds
 * variables; `args` adds options (e.g. `--https`).
 */
export function startTestServer(dataRoot: string, env: Record<string, string> = {}, args: string[] = []): Promise<TestServer> {
  const child = spawn(process.execPath, [require.resolve('tsx/cli'), 'gui/server.ts', '--port', '0', ...args], {
    cwd: ROOT,
    env: { ...process.env, GRADER_DATA_ROOT: dataRoot, GRADER_MIRROR_ENV: path.join(dataRoot, 'mirror.env'), GUI_REBUILD_DELAY_MS: '300', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    }
  };
  child.stderr!.on('data', (d) => process.stderr.write(d));

  return new Promise<TestServer>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => {
      void stop();
      reject(new Error(`the GUI server did not start within 60 s:\n${out}`));
    }, 60_000);
    child.stdout!.on('data', (d: Buffer) => {
      out = (out + d.toString()).slice(-10_000);
      const ready = READY.exec(out);
      const secure = READY_HTTPS.exec(out);
      if (ready && (secure || !args.includes('--https'))) {
        clearTimeout(timer);
        resolve({ url: ready[1], ...(secure ? { httpsUrl: secure[1] } : {}), stop });
      }
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`the GUI server exited (${signal ?? code}) before it was ready:\n${out}`));
    });
  });
}
