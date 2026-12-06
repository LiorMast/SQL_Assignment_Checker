import { spawn } from 'node:child_process';

/** The parsed structured output, or why there is none; `retry` only for output that can come out right next time. */
export type ClaudeReply = { ok: true; output: unknown } | { ok: false; reason: string; retry: boolean };

export interface ClaudeCall {
  prompt: string;
  systemPromptFile: string;
  jsonSchema: object;
  /** --add-dir. */
  dirs: string[];
  cwd: string;
}

/** Text of a usage-limit or rate-limit stop (subscription limits); never retried. */
const LIMIT = /usage limit|rate.?limit|limit reached|hit your (\w+ )?limit|out of (extra )?usage/i;
const TIMEOUT_MS = 20 * 60_000;

const firstLine = (s: string) => s.trim().split('\n')[0].slice(0, 300);

/**
 * `claude -p` (or GRADER_CLAUDE_BIN), isolated: safe mode (no CLAUDE.md, plugins, hooks or MCP servers), Read as
 * the only tool, restricted mode (Read confined to the cwd and the --add-dir folders: a read elsewhere is denied),
 * no saved session, and no API key in the environment so the subscription is used.
 */
export function claudeArgs(call: ClaudeCall): string[] {
  return [
    '-p', call.prompt,
    '--model', 'opus',
    '--effort', 'high',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(call.jsonSchema),
    '--safe-mode',
    '--restricted',
    '--tools', 'Read',
    '--allowedTools', 'Read',
    '--strict-mcp-config',
    '--add-dir', ...call.dirs,
    '--no-session-persistence',
    '--system-prompt-file', call.systemPromptFile,
  ];
}

/** Reads the `--output-format json` envelope: `structured_output`, or `result` as a JSON string. */
function parseEnvelope(stdout: string, stderr: string, code: number | null): ClaudeReply {
  let envelope: { is_error?: boolean; result?: unknown; structured_output?: unknown } | undefined;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    /* not JSON: handled below */
  }
  const message = (typeof envelope?.result === 'string' ? envelope.result : stdout) || stderr;
  const limited = LIMIT.test(message) || LIMIT.test(stderr);
  const limitStop: ClaudeReply = { ok: false, reason: `הגעת למגבלת השימוש של Claude: ${firstLine(message)}`, retry: false };
  if (code !== 0 || envelope?.is_error) return limited ? limitStop : { ok: false, reason: `claude נכשל (קוד ${code}): ${firstLine(message)}`, retry: false };
  let output = envelope?.structured_output;
  if (output === undefined && typeof envelope?.result === 'string') {
    try {
      output = JSON.parse(envelope.result);
    } catch {
      /* not JSON */
    }
  }
  if (output !== undefined && output !== null) return { ok: true, output };
  if (limited) return limitStop;
  return { ok: false, reason: `הפלט של claude אינו JSON תקין: ${firstLine(message) || '(ריק)'}`, retry: true };
}

/** Runs one call; never throws. */
export function callClaude(call: ClaudeCall): Promise<ClaudeReply> {
  const bin = process.env.GRADER_CLAUDE_BIN || 'claude';
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return new Promise((resolve) => {
    const child = spawn(bin, claudeArgs(call), { cwd: call.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, TIMEOUT_MS);
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ ok: false, reason: error.code === 'ENOENT' ? `claude לא נמצא (${bin})` : `לא ניתן להפעיל את claude: ${error.message}`, retry: false });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) resolve({ ok: false, reason: `claude לא הסתיים תוך ${TIMEOUT_MS / 60_000} דקות`, retry: false });
      else resolve(parseEnvelope(stdout, stderr, code));
    });
  });
}
