// Test double for the `claude` CLI, used through GRADER_CLAUDE_BIN; no test may call the real binary.
// It prints the same JSON envelope as `claude -p --output-format json --json-schema …`.
//   FAKE_CLAUDE_RESPONSES  JSON file: "<task>:<subId>" or "<task>" → FakeResponse. The task is the
//                          --system-prompt-file's base name; the submission is the cwd's base name.
//   FAKE_CLAUDE_LOG        optional; one JSON line per call start and end (with the env's keys), to count
//                          calls, check the child environment and measure concurrency.
import fs from 'node:fs';
import path from 'node:path';

export interface FakeResponse {
  /** The structured object (envelope `structured_output`, and `result` as its JSON string). */
  output?: unknown;
  /** Raw stdout instead of an envelope (e.g. invalid JSON). */
  stdout?: string;
  /** An error envelope (`is_error: true`) with this text as `result`. */
  error?: string;
  /** Exit code; default 0, or 1 with `error`. */
  exit?: number;
  delayMs?: number;
}

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const task = path.basename(option('--system-prompt-file') ?? '', '.md');
const sub = path.basename(process.cwd());
const log = (event: string, extra: object = {}) => {
  if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ event, task, sub, t: Date.now(), ...extra })}\n`);
};

async function main() {
  log('start', { env: Object.keys(process.env), args });
  const responses: Record<string, FakeResponse> = JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_RESPONSES ?? '', 'utf8'));
  // Like the real CLI (2.1.x): only a draft-07 (or unnamed) JSON Schema is accepted.
  const schema = JSON.parse(option('--json-schema') ?? 'null');
  const r: FakeResponse =
    schema?.$schema && schema.$schema !== 'http://json-schema.org/draft-07/schema#'
      ? { error: `Error: --json-schema is not a valid JSON Schema: no schema with key or ref "${schema.$schema}"` }
      : (responses[`${task}:${sub}`] ?? responses[task] ?? { error: `fake-claude: no response for ${task}:${sub}` });
  await new Promise((done) => setTimeout(done, r.delayMs ?? 0));
  const envelope = (fields: object) => JSON.stringify({ type: 'result', subtype: 'success', num_turns: 2, usage: { input_tokens: 1, output_tokens: 1 }, ...fields });
  if (r.stdout !== undefined) {
    process.stdout.write(r.stdout);
    process.exitCode = r.exit ?? 0;
  } else if (r.error !== undefined) {
    process.stdout.write(envelope({ is_error: true, result: r.error }));
    process.exitCode = r.exit ?? 1;
  } else {
    process.stdout.write(envelope({ is_error: false, result: JSON.stringify(r.output), structured_output: r.output }));
    process.exitCode = r.exit ?? 0;
  }
  log('end');
}

main();
