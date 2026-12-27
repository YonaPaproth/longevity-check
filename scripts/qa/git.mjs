// Read-only access to Git objects. Never checks out, executes or configures anything from the reviewed revision.
import { execFileSync } from 'node:child_process';
import { risk, sha } from './review.mjs';

const NO_DRIVERS = ['--no-ext-diff', '--no-textconv', '--no-renames'];
const utf8 = (buffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);

export function repository(cwd) {
  const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {
    cwd, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024,
  });
  const line = (...args) => utf8(git(...args)).trim();
  // Commits and blobs never change, so each is read once.
  const once = (load) => { const seen = new Map(); return (key) => { if (!seen.has(key)) seen.set(key, load(key)); return seen.get(key); }; };
  const type = once((id) => line('cat-file', '-t', id));
  const content = once((id) => utf8(git('cat-file', 'blob', id)));
  const tree = once((commit) => new Map(utf8(git('ls-tree', '-r', '-z', '--full-tree', commit)).split('\0')
    .map((row) => /^\d+ blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(row)).filter(Boolean).map(([, id, file]) => [file, id])));
  const repo = {
    commit(id) {
      if (type(sha.parse(id)) !== 'commit') throw new Error(`${id} is not a commit`);
      return id;
    },
    blob(commit, file) { return tree(commit).get(file) ?? null; },
    /** File content at a commit, or null when the file does not exist there. */
    read(commit, file) {
      const id = repo.blob(commit, file);
      return id === null ? null : content(id);
    },
    /** [{ file, added, removed }], sorted by path. Counts are null for binary files. */
    changes(base, head) {
      return utf8(git('diff', '-z', '--numstat', ...NO_DRIVERS, base, head)).split('\0').filter(Boolean).map((row) => {
        const [, added, removed, file] = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(row);
        return { file, added: added === '-' ? null : Number(added), removed: removed === '-' ? null : Number(removed) };
      }).sort((a, b) => (a.file < b.file ? -1 : 1));
    },
    diff(base, head, files) {
      return files.length
        ? utf8(git('diff', '--no-color', '--full-index', ...NO_DRIVERS, base, head, '--', ...files.map((f) => `:(literal,top)${f}`)))
        : '';
    },
    /** Commits of a pull request. Uses the Git remote only: no API, no token, no working-tree change. */
    pullRequest(number, { base } = {}) {
      git('fetch', '--quiet', '--no-tags', 'origin', `refs/pull/${number}/head`);
      const head = line('rev-parse', 'FETCH_HEAD');
      git('fetch', '--quiet', '--no-tags', 'origin', 'main');
      const main = line('rev-parse', 'FETCH_HEAD');
      const merged = base ?? line('merge-base', main, head);
      if (merged === head) throw new Error(`PR ${number} is already in main; pass --base explicitly`);
      return { base: merged, head, mainMoved: merged !== main };
    },
    currentHead(number) {
      const head = line('ls-remote', 'origin', `refs/pull/${number}/head`).split('\t')[0];
      return sha.parse(head);
    },
    ignored(file) {
      try { git('check-ignore', '-q', '--', file); return true; } catch { return false; }
    },
    /** Risk of a change set. Any doubt is high. */
    risk(base, head) {
      const raw = git('diff-tree', '--no-commit-id', '-r', '-z', '--raw', '--no-abbrev', ...NO_DRIVERS, base, head);
      const fields = utf8(raw).split('\0');
      if (fields.length > 201) return 'high';
      const changes = [];
      for (let i = 0; i < fields.length - 1; i += 2) {
        const match = /^:100644 100644 ([a-f0-9]{40}) ([a-f0-9]{40}) M$/.exec(fields[i]);
        if (!match) return 'high';
        const [before, after] = match.slice(1).map((id) => utf8(git('cat-file', 'blob', id)));
        changes.push({ file: fields[i + 1], before, after });
      }
      return risk(changes);
    },
  };
  return repo;
}
