// Validates claim-review files against the schema and its cross-field rules, and keeps the committed JSON Schema
// (data/schema/claim-review.schema.json) in sync with the zod definition.
//
// Usage: node scripts/validate-claim-reviews.mjs [paths...] [--check-schema | --write-schema] [--root <dir>]
//   paths             review files (*.claims.yaml) or directories to scan; none = only the schema check
//   --check-schema    fail if the committed JSON Schema differs from the definition (default when no path is given)
//   --write-schema    regenerate data/schema/claim-review.schema.json
// Exit codes: 0 ok, 1 invalid review or schema out of sync, 2 usage error.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { resolveRoot } from './lib/repo-root.mjs';
import { jsonSchema, validateReview } from './lib/citation-audit/claim-review.mjs';

const matter = createRequire(import.meta.url)('gray-matter');
const ARGV = process.argv.slice(2);
const root = resolveRoot(ARGV);
const flags = new Set(['--check-schema', '--write-schema']);
const paths = [];
for (let i = 0; i < ARGV.length; i++) {
  if (ARGV[i] === '--') continue;
  else if (ARGV[i] === '--root') i += 1;
  else if (flags.has(ARGV[i])) continue;
  else if (ARGV[i].startsWith('--')) { console.error(`  ✗ Unknown argument: ${ARGV[i]}`); process.exit(2); }
  else paths.push(ARGV[i]);
}

const schemaFile = path.join(root, 'data/schema/claim-review.schema.json');
const generated = `${JSON.stringify(jsonSchema(), null, 2)}\n`;
let failed = false;

if (ARGV.includes('--write-schema')) {
  fs.mkdirSync(path.dirname(schemaFile), { recursive: true });
  fs.writeFileSync(schemaFile, generated);
  console.log(`  ✓ wrote ${path.relative(root, schemaFile)}`);
}
if (ARGV.includes('--check-schema') || (paths.length === 0 && !ARGV.includes('--write-schema'))) {
  if (!fs.existsSync(schemaFile) || fs.readFileSync(schemaFile, 'utf8') !== generated) {
    console.error('  ✗ data/schema/claim-review.schema.json is missing or out of sync; run with --write-schema');
    failed = true;
  } else {
    console.log('  ✓ JSON Schema is in sync with the definition');
  }
}

const files = [];
for (const p of paths) {
  const abs = path.resolve(root, p);
  if (!fs.existsSync(abs)) { console.error(`  ✗ Not found: ${p}`); process.exit(2); }
  if (fs.statSync(abs).isDirectory()) for (const f of fs.readdirSync(abs).filter((x) => x.endsWith('.claims.yaml')).sort()) files.push(path.join(abs, f));
  else files.push(abs);
}
for (const file of files) {
  let data;
  try {
    data = matter.read(file).data;
  } catch (error) {
    console.error(`  ✗ ${path.relative(root, file)}: cannot parse (${error.message})`);
    failed = true;
    continue;
  }
  const errors = validateReview(data);
  if (errors.length) {
    failed = true;
    console.error(`  ✗ ${path.relative(root, file)}`);
    for (const e of errors) console.error(`      - ${e}`);
  } else {
    const approved = data.claims.filter((c) => c.dimensions.human_approval.status === 'approved').length;
    console.log(`  ✓ ${path.relative(root, file)}: ${data.claims.length} claim(s), ${approved} approved by a human`);
  }
}
process.exit(failed ? 1 : 0);
