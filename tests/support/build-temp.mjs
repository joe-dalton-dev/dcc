// Test-only: run `node build.mjs` in a temporary copy of the repository, so unit tests can check the build's output
// (SPEC F1-AC1) without touching the working tree's dist/. node_modules and vendor/node_modules are linked, not copied.
// One build per test process (the result is cached).
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SKIP = new Set(['.git', 'node_modules', 'dist', 'reports', 'coverage', 'prior-art', 'design', '.wrangler']);

let cached = null;

/** Build into a temporary copy. Returns { dir, dist, status, output }; the copy is removed when the process exits. */
export function buildTemp() {
  if (cached) return cached;
  const dir = mkdtempSync(path.join(tmpdir(), 'dcc-build-'));
  cpSync(ROOT, dir, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(ROOT, src);
      if (!rel) return true;
      const parts = rel.split(path.sep);
      if (SKIP.has(parts[0])) return false;
      if (parts[0] === 'vendor' && parts[1] === 'node_modules') return false;
      return true;
    },
  });
  for (const rel of ['node_modules', 'vendor/node_modules']) {
    if (existsSync(path.join(ROOT, rel))) symlinkSync(path.join(ROOT, rel), path.join(dir, rel), 'dir');
  }
  const r = spawnSync(process.execPath, ['build.mjs'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  cached = { dir, dist: path.join(dir, 'dist'), status: r.status, output: `${r.stdout || ''}${r.stderr || ''}${r.error || ''}` };
  return cached;
}
