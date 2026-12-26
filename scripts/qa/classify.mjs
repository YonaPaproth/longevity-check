// Run from the trusted base checkout. Read Git objects without checking out
// the target, executing diff drivers or trusting paths supplied by the author.
import { execFileSync } from 'node:child_process';
import { risk, sha } from './review.mjs';

function git(...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: new URL('../../', import.meta.url), stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function classify(base, head) {
  sha.parse(base);
  sha.parse(head);
  for (const id of [base, head])
    if (git('cat-file', '-t', id).toString().trim() !== 'commit') return 'high';
  const raw = git('diff-tree', '--no-commit-id', '-r', '-z', '--raw', '--no-abbrev',
    '--no-renames', '--no-ext-diff', '--no-textconv', base, head);
  const fields = new TextDecoder('utf-8', { fatal: true }).decode(raw).split('\0');
  const changes = [];
  if (fields.length > 201) return 'high';
  const read = id => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(git('cat-file', 'blob', id));
  for (let i = 0; i < fields.length - 1; i += 2) {
    const match = /^:100644 100644 ([a-f0-9]{40}) ([a-f0-9]{40}) M$/.exec(fields[i]);
    if (!match) return 'high';
    changes.push({ file: fields[i + 1], before: read(match[1]), after: read(match[2]) });
  }
  return risk(changes);
}

try {
  console.log(classify(...process.argv.slice(2)));
} catch {
  console.log('high');
  process.exitCode = 1;
}
