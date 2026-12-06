import fs from 'node:fs';
import path from 'node:path';
import { resultsDir } from './paths';

export interface LockInfo {
  pid: number;
  kind: string;
  at: string;
}

export const lockFile = (exercise: string) => path.join(resultsDir(exercise), '.lock');

function readLock(file: string): LockInfo | undefined {
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LockInfo>;
    return typeof info.pid === 'number' ? { pid: info.pid, kind: String(info.kind ?? ''), at: String(info.at ?? '') } : undefined;
  } catch {
    return undefined;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The live holder of the exercise's lock, if any (a lock of a dead process doesn't count). */
export function lockedBy(exercise: string): LockInfo | undefined {
  const info = readLock(lockFile(exercise));
  return info && alive(info.pid) ? info : undefined;
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Removes the lock when it is stale; the check and the delete happen under a guard folder, so two
 *  processes can't both take over (the second would delete the first one's live lock). */
function removeIfStale(file: string): boolean {
  const guard = `${file}.takeover`;
  try {
    fs.mkdirSync(guard);
  } catch {
    // A guard left by a crashed process (older than 10 s) is removed.
    try {
      if (Date.now() - fs.statSync(guard).mtimeMs > 10_000) fs.rmSync(guard, { recursive: true, force: true });
    } catch {}
    return false;
  }
  try {
    const holder = readLock(file);
    if (holder && (holder.pid === process.pid || !alive(holder.pid))) fs.rmSync(file, { force: true });
    else if (!holder) {
      // Unreadable: only a lock that has been that way for a while is garbage.
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > 2000) fs.rmSync(file, { force: true });
      } catch {}
    }
    return true;
  } finally {
    fs.rmSync(guard, { recursive: true, force: true });
  }
}

export function tryLock(exercise: string, kind: string): { release(): void } | { heldBy: LockInfo } {
  const file = lockFile(exercise);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const info: LockInfo = { pid: process.pid, kind, at: new Date().toISOString() };
  // The content is written to a private file first and hard-linked into place: the lock appears
  // complete, and linking fails when one exists.
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(temp, JSON.stringify(info));
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        fs.linkSync(temp, file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const holder = readLock(file);
        if (holder && holder.pid !== process.pid && alive(holder.pid)) return { heldBy: holder };
        if (!removeIfStale(file)) sleep(20);
        continue;
      }
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        process.removeListener('exit', release);
        // Only remove our own lock.
        if (readLock(file)?.pid === process.pid) fs.rmSync(file, { force: true });
      };
      process.on('exit', release);
      return { release };
    }
    return { heldBy: readLock(file) ?? { pid: 0, kind: 'unknown', at: '' } };
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function busyMessage(exercise: string, info: LockInfo): string {
  const d = new Date(info.at);
  const since = Number.isNaN(d.getTime()) ? info.at : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${exercise} is busy: ${info.kind} (pid ${info.pid}) since ${since}`;
}
