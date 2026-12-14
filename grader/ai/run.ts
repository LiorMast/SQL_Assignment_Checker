import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../files';
import { cacheDir, workDir } from '../paths';
import { callClaude } from './claude-code';

/** Most `claude` processes in flight at once, across every task (subscription limits). */
export const AI_CONCURRENCY = 2;

/** `claude` processes this process started (cached answers don't count); the CLI prints it. */
export const aiStats = { calls: 0 };

export interface AiTask<T> {
  ex: string;
  subId: string;
  name: 'extract' | 'review' | 'facts';
  /** The system prompt file (exercises/<ex>/ai/<task>.md). */
  promptFile: string;
  prompt: string;
  /** --add-dir. */
  dirs: string[];
  /** The working folder; default: the submission's work dir (.work/<ex>/<subId>). */
  cwd?: string;
  schema: z.ZodType<T>;
  /** Files whose contents are part of the cache key. */
  inputs: string[];
  refresh?: boolean;
}

export type AiResult<T> = { ok: true; value: T } | { ok: false; reason: string };

let active = 0;
const waiting: (() => void)[] = [];

/** Runs fn once fewer than AI_CONCURRENCY calls are in flight. */
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= AI_CONCURRENCY) await new Promise<void>((go) => waiting.push(go));
  else active++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

/** sha256 of the prompt file, the prompt, the inputs' contents and the schema. */
function cacheKey(task: Pick<AiTask<unknown>, 'promptFile' | 'prompt' | 'inputs'>, jsonSchema: object): string {
  const hash = createHash('sha256');
  for (const part of [fs.readFileSync(task.promptFile), task.prompt, ...task.inputs.map((f) => fs.readFileSync(f)), JSON.stringify(jsonSchema)]) {
    hash.update(part).update('\0');
  }
  return hash.digest('hex');
}

const issues = (error: z.ZodError) => error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');

/**
 * Asks Claude Code for a JSON answer that `schema` validates. Answers are cached in
 * .cache/ai/<ex>/<subId>/<task>-<sha256>.json; `refresh` asks again. Invalid JSON or a schema failure is retried
 * once; a failed run or a usage-limit stop is not. Never throws for an AI failure: the reason (Hebrew) is returned.
 */
export async function runAi<T>(task: AiTask<T>): Promise<AiResult<T>> {
  // Claude Code validates --json-schema as draft-07; it rejects zod's default draft 2020-12 `$schema`.
  const jsonSchema = z.toJSONSchema(task.schema, { target: 'draft-7' });
  const file = path.join(cacheDir, 'ai', task.ex, task.subId, `${task.name}-${cacheKey(task, jsonSchema)}.json`);
  if (!task.refresh && fs.existsSync(file)) {
    const cached = task.schema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (cached.success) return { ok: true, value: cached.data };
  }
  let reason = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    const reply = await limited(() => {
      aiStats.calls++;
      return callClaude({ prompt: task.prompt, systemPromptFile: task.promptFile, jsonSchema, dirs: task.dirs, cwd: task.cwd ?? path.join(workDir(task.ex), task.subId) });
    });
    if (!reply.ok) {
      if (!reply.retry) return { ok: false, reason: reply.reason };
      reason = reply.reason;
      continue;
    }
    const parsed = task.schema.safeParse(reply.output);
    if (parsed.success) {
      writeFileAtomic(file, JSON.stringify(parsed.data, null, 2));
      return { ok: true, value: parsed.data };
    }
    reason = `הפלט של claude אינו תואם לסכמה: ${issues(parsed.error)}`;
  }
  return { ok: false, reason };
}
