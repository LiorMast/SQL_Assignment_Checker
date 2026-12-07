import { build } from 'esbuild';
import path from 'node:path';
import { ROOT } from '../grader/paths';

export const CLIENT_ENTRY = path.join(ROOT, 'gui', 'client', 'main.ts');

/**
 * Bundles the browser code (gui/client/main.ts and what it imports) into one ES module, with an inline
 * source map. The client may not import `node:` modules: the build fails on them. A build error is
 * thrown with esbuild's message.
 */
export async function buildClient(): Promise<string> {
  const result = await build({
    entryPoints: [CLIENT_ENTRY],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    sourcemap: 'inline',
    charset: 'utf8',
    logLevel: 'silent',
    absWorkingDir: ROOT,
  });
  return result.outputFiles[0].text;
}
