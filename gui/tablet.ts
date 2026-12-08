// The tablet round trip over adb: send a submission's clean PDF to the tablet and open it in Samsung Notes, then find
// the copy Samsung Notes saved and pull it back. adb runs through execFile (no shell here), but `adb shell` joins its
// arguments into one command line for the device's shell: the paths on the device are built only from constants and a
// validated exercise key and submission id.
// The constants were checked on the grader's tablet (spec, "Spike results (tablet)"): Samsung Notes opens the file://
// URI and saves the handwriting over the pushed file.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SUBMISSION_ID } from '../grader/manifest';
import { HttpError } from './http';
import type { DeviceState } from './shared/doc';

const execFileAsync = promisify(execFile);

export const NOTES_PACKAGE = 'com.samsung.android.app.notes';
export const PUSH_DIR = '/sdcard/Documents/Grading';
/** Where Samsung Notes may save the handwritten copy: over the pushed file, or a "save as" copy elsewhere. */
export const SAVED_DIRS = [PUSH_DIR, '/sdcard/Documents', '/sdcard/Download'];
/** Where the local CA is pushed for its one-time install (Settings → install a CA certificate from device storage). */
export const CA_REMOTE = '/sdcard/Download/sql-checker-ca.crt';
/** How the pushed file is handed to Samsung Notes: a file:// URI (it works on Android 14 / One UI 6.1). */
export const OPEN_URI = 'file' as const;


const NOT_INSTALLED = 'adb אינו מותקן';
const DEVICE_PROBLEM: Record<Exclude<DeviceState['state'], 'one'>, string> = {
  none: 'לא מחובר טאבלט (adb devices ריק)',
  unauthorized: 'יש לאשר את החיבור בטאבלט',
  several: 'מחוברים כמה מכשירים – נתקו את המיותרים',
};

/** Runs adb; a missing adb is a 503, a failed command a 502 with adb's first line of error. */
async function adb(args: string[], timeout = 60_000): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync(process.env.GRADER_ADB_BIN || 'adb', args, { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 });
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === 'ENOENT') throw new HttpError(503, NOT_INSTALLED);
    const line = (e.stderr || e.message).trim().split('\n')[0];
    throw new HttpError(502, `adb נכשל: ${line}`);
  }
}

export async function deviceState(): Promise<DeviceState> {
  let stdout: string;
  try {
    ({ stdout } = await adb(['devices', '-l'], 15_000));
  } catch (error) {
    if (error instanceof HttpError && error.status === 503) return { adb: false, state: 'none' };
    throw error;
  }
  // "<serial>  <state> [usb:… product:… model:SM_P613 …]", after a "List of devices attached" header.
  const rows = stdout
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((r) => r.length >= 2 && r[0] !== 'List' && !r[0].startsWith('*'));
  const ready = rows.filter((r) => r[1] === 'device');
  if (ready.length > 1) return { adb: true, state: 'several' };
  if (ready.length === 1) {
    const model = ready[0].find((p) => p.startsWith('model:'))?.slice('model:'.length).replace(/_/g, ' ');
    return { adb: true, state: 'one', ...(model ? { model } : {}) };
  }
  return { adb: true, state: rows.some((r) => r[1] === 'unauthorized') ? 'unauthorized' : 'none' };
}

/** Exactly one tablet, ready: else the reason, in Hebrew. */
async function requireDevice(): Promise<void> {
  const s = await deviceState();
  if (!s.adb) throw new HttpError(503, NOT_INSTALLED);
  if (s.state !== 'one') throw new HttpError(409, DEVICE_PROBLEM[s.state]);
}

/** The submission's file name on the tablet (without .pdf): `${ex}-${id}`, from a safe exercise key and submission id only. */
export function remoteName(ex: string, id: string): string {
  if (!/^[a-z0-9]+$/.test(ex) || !SUBMISSION_ID.test(id)) throw new Error(`unsafe name for the tablet: ${ex}-${id}`);
  return `${ex}-${id}`;
}

/**
 * Pushes `pdf` to PUSH_DIR and asks Samsung Notes to open it. pushedAt is the tablet's own clock right after the push
 * (what findSaved compares the saved files' times with, so a clock difference between the PC and the tablet doesn't matter).
 */
export async function pushAndOpen(ex: string, id: string, pdf: string): Promise<{ opened: boolean; path: string; pushedAt: string }> {
  await requireDevice();
  const remote = `${PUSH_DIR}/${remoteName(ex, id)}.pdf`;
  await adb(['shell', 'mkdir', '-p', PUSH_DIR]);
  await adb(['push', pdf, remote], 180_000);
  const seconds = Number((await adb(['shell', 'date', '+%s'])).stdout.trim());
  const pushedAt = new Date(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Date.now()).toISOString();
  let opened = false;
  try {
    const { stdout, stderr } = await adb(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-t', 'application/pdf', '-p', NOTES_PACKAGE, '-d', `file://${remote}`]);
    opened = !/^Error|Exception/m.test(`${stdout}\n${stderr}`);
  } catch {
    // Not opened: the file is on the tablet all the same.
  }
  return { opened, path: remote, pushedAt };
}

/**
 * The newest PDF in SAVED_DIRS named for the submission and changed after `since`; undefined when none. The name must
 * stand on its own ("ex1-123456 (1).pdf" counts, "ex1-1234567.pdf" — another submission — doesn't).
 */
export async function findSaved(ex: string, id: string, since: Date): Promise<string | undefined> {
  await requireDevice();
  const name = remoteName(ex, id);
  // name holds only [a-z0-9-]: safe in a pattern as it is.
  const ours = new RegExp(`(^|[^a-z0-9])${name}([^a-z0-9][^/]*)?\\.pdf$`, 'i');
  let newest: { path: string; mtime: number } | undefined;
  for (const dir of SAVED_DIRS) {
    let stdout: string;
    try {
      ({ stdout } = await adb(['shell', 'stat', '-c', '%Y:%n', `${dir}/*${name}*`]));
    } catch {
      continue; // nothing there
    }
    for (const line of stdout.split('\n')) {
      const m = /^(\d+):(.+)$/.exec(line.trim());
      if (!m || !ours.test(m[2].slice(m[2].lastIndexOf('/') + 1))) continue;
      const mtime = Number(m[1]) * 1000;
      if (mtime > since.getTime() && (!newest || mtime > newest.mtime)) newest = { path: m[2], mtime };
    }
  }
  return newest?.path;
}

/** Copies a file to the tablet (`remote` is one of this module's constant paths). */
export async function pushFile(local: string, remote: string): Promise<void> {
  await requireDevice();
  await adb(['push', local, remote], 180_000);
}

export async function pull(remote: string, local: string): Promise<void> {
  await adb(['pull', remote, local], 180_000);
}
