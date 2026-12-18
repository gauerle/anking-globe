// Run before publishing dist/. Everything in it must come from the repository: the built page and
// its assets, plus the files tracked in public/. Anything else (a cut-out photo, a stray backup,
// a source map) was only on this machine and is refused, so it never reaches the public site.
// usage: node scripts/check-release.mjs [dist dir]
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const dist = process.argv[2] || 'dist';

// Paths under public/, relative to it. Run from the repository root so git and dist/ agree.
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const publicFiles = (...args) =>
  new Set(
    execFileSync('git', ['ls-files', '-z', ...args, '--', 'public'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean)
      .map(path => path.slice('public/'.length))
  );

const tracked = publicFiles();
// Untracked and ignored files alike (no --exclude-standard): Vite copies everything in public/,
// so a file there that was never committed would otherwise pass the assets pattern below.
const untracked = publicFiles('--others');

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield relative(dist, path).split(sep).join('/');
  }
}

const allowed = file =>
  !untracked.has(file) &&
  (file === 'index.html' ||
    tracked.has(file) ||
    (/^assets\/[\w.-]+\.(js|css|woff2?|svg|png|jpe?g|webp|json)$/.test(file) && !file.endsWith('.map')));

const refused = [...walk(dist)].filter(file => !allowed(file));
if (refused.length) {
  console.error(`Not publishing: ${dist}/ holds files that are not part of the repository:`);
  for (const file of refused) console.error(`  ${file}`);
  console.error('Move them out of public/ (or commit them if they are meant to be public), then build again.');
  process.exit(1);
}
console.log(`Release check passed: ${dist}/ holds only the build and tracked public files.`);
