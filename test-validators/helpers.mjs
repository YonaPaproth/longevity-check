// Shared helpers for the validator tests. Every CLI run uses a temporary fixture root and a cwd that is NOT the
// repository, which also proves the scripts no longer depend on the caller's directory or a machine-specific path.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function tmpRoot(prefix = 'validators-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
}

/** Runs a repo script against a fixture root from a neutral cwd. */
export function run(script, root, args = []) {
  const r = spawnSync(process.execPath, ['--import', TSX, path.join(repo, script), '--root', root, ...args], {
    cwd: os.tmpdir(),
    encoding: 'utf8',
    env: { ...process.env, NODE_PATH: path.join(repo, 'node_modules') },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Minimal valid knowledge graph: ingredient, symptom, product and two valid relation files. */
export function writeGraph(root) {
  write(root, 'data/entities/ingredients/a.json', { id: 'a', type: 'ingredient', name: 'A' });
  write(root, 'data/entities/symptoms/s.json', { id: 's', type: 'symptom', name: 'S' });
  write(root, 'data/entities/products/p.json', { id: 'p', type: 'product', name: 'P' });
  write(root, 'data/relations/by-entity/a.json', {
    entity: 'a',
    relations: [{ relation: 'wird_eingesetzt_fuer', target: 's', direction: 'outgoing', confidence: 0.7, source: 'expert-review' }],
  });
  write(root, 'data/relations/by-entity/p.json', {
    entity: 'p',
    relations: [{ relation: 'enthaelt', target: 'a', direction: 'outgoing', confidence: 0.9, source: 'label' }],
  });
}

export function relation(entity, target) {
  return { entity, relations: [{ relation: 'wird_eingesetzt_fuer', target, direction: 'outgoing', confidence: 0.7, source: 'expert-review' }] };
}

export function dossier({ title = 'A', slug = 'a' } = {}) {
  const titleLine = title === null ? '' : `title: "${title}"\n`;
  return `---\n${titleLine}slug: "${slug}"\nsummary: "Kurz"\npublishedAt: 2026-01-01\nupdatedAt: 2026-01-02\naliases:\n  - "alpha"\nkey_studies:\n  - pmid: "123"\n    title: "T"\n---\n\nText\n`;
}
