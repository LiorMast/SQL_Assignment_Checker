// Test double for adb, used through GRADER_ADB_BIN (a wrapper script); no test may call the real one.
//   FAKE_ADB_DIR    a folder standing in for the tablet's /sdcard; `am start` calls are logged to <dir>/am.log
//   FAKE_ADB_STATE  none | one | unauthorized | several (default one)
// It knows the commands gui/tablet.ts sends: devices -l, push, pull, and shell mkdir -p / date +%s / stat -c / am start.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const dir = process.env.FAKE_ADB_DIR!;
const state = process.env.FAKE_ADB_STATE ?? 'one';

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
const local = (remote: string) => {
  if (!remote.startsWith('/sdcard/')) fail(`fake-adb: not under /sdcard: ${remote}`);
  return path.join(dir, remote.slice('/sdcard/'.length));
};

const ROWS: Record<string, string[]> = {
  none: [],
  one: ['R52N123ABC             device usb:1-1 product:gta4lwifi model:SM_P613 device:gta4lwifi transport_id:1'],
  unauthorized: ['R52N123ABC             unauthorized usb:1-1 transport_id:1'],
  several: ['R52N123ABC             device usb:1-1 model:SM_P613 transport_id:1', 'emulator-5554          device product:sdk model:sdk transport_id:2'],
};

const [command, ...rest] = args;
if (command === 'devices') {
  process.stdout.write(`List of devices attached\n${ROWS[state].map((r) => `${r}\n`).join('')}\n`);
  process.exit(0);
}
if (state !== 'one') fail(state === 'none' ? 'error: no devices/emulators found' : 'error: more than one device/emulator');

if (command === 'push') {
  const to = local(rest[1]);
  fs.copyFileSync(rest[0], to);
  // adb push keeps the source's modification time.
  const { atime, mtime } = fs.statSync(rest[0]);
  fs.utimesSync(to, atime, mtime);
  process.stdout.write(`${rest[0]}: 1 file pushed.\n`);
} else if (command === 'pull') {
  if (!fs.existsSync(local(rest[0]))) fail(`adb: error: remote object '${rest[0]}' does not exist`);
  fs.copyFileSync(local(rest[0]), rest[1]);
} else if (command === 'shell') {
  // adb shell joins its arguments into one command line for the device's shell.
  const line = rest.join(' ');
  let m: RegExpExecArray | null;
  if ((m = /^mkdir -p (\S+)$/.exec(line))) {
    fs.mkdirSync(local(m[1]), { recursive: true });
  } else if (line === 'date +%s') {
    process.stdout.write(`${Math.floor(Date.now() / 1000)}\n`);
  } else if ((m = /^stat -c %Y:%n (\S+)\/\*(\S+)\*$/.exec(line))) {
    const [, remoteDir, part] = m;
    const folder = local(remoteDir);
    const names = fs.existsSync(folder) ? fs.readdirSync(folder).filter((n) => n.includes(part) && fs.statSync(path.join(folder, n)).isFile()) : [];
    if (!names.length) fail(`stat: '${remoteDir}/*${part}*': No such file or directory`);
    for (const n of names) process.stdout.write(`${Math.floor(fs.statSync(path.join(folder, n)).mtimeMs / 1000)}:${remoteDir}/${n}\n`);
  } else if (line.startsWith('am start ')) {
    fs.appendFileSync(path.join(dir, 'am.log'), `${JSON.stringify(rest)}\n`);
    process.stdout.write('Starting: Intent { act=android.intent.action.VIEW }\n');
  } else {
    fail(`fake-adb: unknown shell command: ${line}`);
  }
} else {
  fail(`fake-adb: unknown command: ${args.join(' ')}`);
}
