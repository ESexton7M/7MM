/**
 * Runs the frontend unit tests (src/**\/*.test.ts) with Node's built-in test
 * runner: esbuild (already used by Vite) bundles each test file to plain JS
 * in a temp dir, then `node --test` runs them. No extra test framework.
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const src = join(root, 'src');

const findTests = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return findTests(full);
    return /\.test\.tsx?$/.test(name) ? [full] : [];
  });

const entries = findTests(src);
if (entries.length === 0) {
  console.log('No frontend tests found.');
  process.exit(0);
}

const outdir = mkdtempSync(join(tmpdir(), 'analyzer-tests-'));
try {
  await build({
    entryPoints: entries,
    outdir,
    outbase: src,
    bundle: true,
    platform: 'node',
    format: 'esm',
    outExtension: { '.js': '.mjs' },
    external: ['node:*'],
    define: { 'import.meta.env': '{}' },
    logLevel: 'warning',
  });
  const files = entries.map((e) => join(outdir, relative(src, e)).replace(/\.tsx?$/, '.mjs'));
  const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(outdir, { recursive: true, force: true });
}
