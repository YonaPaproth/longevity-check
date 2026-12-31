// Run from the trusted base checkout. Reads Git objects without checking out
// the target, executing diff drivers or trusting paths supplied by the author.
import { fileURLToPath } from 'node:url';
import { repository } from './git.mjs';

try {
  const [base, head] = process.argv.slice(2);
  const repo = repository(fileURLToPath(new URL('../../', import.meta.url)));
  console.log(repo.risk(repo.commit(base), repo.commit(head)));
} catch {
  console.log('high');
  process.exitCode = 1;
}
