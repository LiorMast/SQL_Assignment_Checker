import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { editsFile, manifestPath, resultsDir } from '../grader/paths';
import { exerciseKeys } from './status';

export type JobKind = 'fetch' | 'grade' | 'report' | 'publish' | 'selftest';

/** A job as the page shows it (the jobs module, Task 11, produces these). */
export interface JobSummary {
  id: string;
  kind: JobKind;
  exercise?: string;
  label: string;
  startedAt: string;
  endedAt?: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  exitCode?: number;
}

/** What the server pushes to open pages over /api/events. */
export type GuiEvent =
  /** `id`: the submission, for 'marks' (a submission's marks or its tablet copy changed). 'doc-settings': gui/doc/settings.ts. */
  | { type: 'changed'; what: 'results' | 'edits' | 'submissions' | 'excel' | 'marks' | 'doc-settings'; exercise?: string; id?: string }
  | { type: 'job'; job: JobSummary }
  /** The group the PC opened (gui/api/focus.ts): the tablet app follows it. */
  | { type: 'focus'; exercise: string; group: string }
  | { type: 'job-line'; id: string; line: string }
  | { type: 'rebuild'; exercise: string; state: 'pending' | 'done' | 'blocked' | 'failed'; message?: string };

const PING_MS = 20_000;

/** Server-sent events: every connected page gets every event. A comment ping every 20 s keeps idle connections open. */
export class EventHub {
  private readonly clients = new Set<ServerResponse>();
  private timer: ReturnType<typeof setInterval> | undefined;

  connect(res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Connection: 'keep-alive',
    });
    res.write('retry: 2000\n\n');
    this.clients.add(res);
    res.on('close', () => {
      this.clients.delete(res);
      if (!this.clients.size) this.stopPing();
    });
    this.timer ??= setInterval(() => this.write(': ping\n\n'), PING_MS).unref();
  }

  broadcast(e: GuiEvent): void {
    this.write(`data: ${JSON.stringify(e)}\n\n`);
  }

  /** Ends every stream and stops the ping timer. */
  close(): void {
    this.stopPing();
    for (const res of this.clients) res.end();
    this.clients.clear();
  }

  private write(text: string): void {
    for (const res of this.clients) res.write(text);
  }

  private stopPing(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

const mtime = (file: string): number => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

type Watched = { file: string; what: Extract<GuiEvent, { type: 'changed' }>['what']; exercise?: string };

function watchedFiles(): Watched[] {
  return exerciseKeys().flatMap((exercise): Watched[] => [
    { file: path.join(resultsDir(exercise), 'results.json'), what: 'results', exercise },
    { file: editsFile(exercise), what: 'edits', exercise },
    { file: manifestPath(exercise), what: 'submissions', exercise },
    // Excel's lock file: grades.xlsx was opened or closed in Excel.
    { file: path.join(resultsDir(exercise), '~$grades.xlsx'), what: 'excel', exercise },
  ]);
}

/** Polls the files the pages show; a changed time (or a file that appeared or went) is broadcast. Returns the stop function. */
export function watchFiles(hub: EventHub, intervalMs = 2000): () => void {
  const seen = new Map<string, number>();
  const poll = (announce: boolean) => {
    for (const w of watchedFiles()) {
      const now = mtime(w.file);
      const before = seen.get(w.file);
      seen.set(w.file, now);
      if (announce && before !== now) hub.broadcast({ type: 'changed', what: w.what, ...(w.exercise ? { exercise: w.exercise } : {}) });
    }
  };
  poll(false);
  const timer = setInterval(() => {
    try {
      poll(true);
    } catch (error) {
      console.error('watching files failed:', error);
    }
  }, intervalMs);
  return () => clearInterval(timer);
}
