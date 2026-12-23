// Ingredient content validator (DE and EN dossiers + backlog consistency).
//
// Usage: pnpm validate:ingredients [--root <dir>]
//   --root <dir>   repository root (default: derived from this file, never a developer machine path or cwd)
//
// Exits 1 on errors, 0 otherwise. Warnings are printed and counted but do not block.
import fs from 'node:fs';
import path from 'node:path';
import { resolveRoot } from './lib/repo-root.mjs';

const root = resolveRoot();
const dirs = {
  de: path.join(root, 'src/content/ingredients'),
  en: path.join(root, 'src/content/en/ingredients'),
};
const backlogPath = path.join(root, 'backlog/ingredients-top-100.md');

const issues = [];
const warnings = [];

function read(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function parseFrontmatter(raw) {
  const match = raw.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  return match[1];
}

function getField(frontmatter, field) {
  const re = new RegExp(`^${field}:\\s*(.+)$`, 'm');
  const match = frontmatter.match(re);
  return match ? match[1].trim() : null;
}

function getStringField(frontmatter, field) {
  const raw = getField(frontmatter, field);
  if (!raw) return null;
  const quoted = raw.match(/^"([\s\S]*)"$/);
  return quoted ? quoted[1] : raw;
}

function getBlock(frontmatter, field) {
  const start = frontmatter.indexOf(`${field}:`);
  if (start === -1) return null;

  const afterStart = frontmatter.slice(start);
  const lines = afterStart.split('\n');
  const collected = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0) {
      collected.push(line.replace(new RegExp(`^${field}:\\s*`), ''));
      continue;
    }

    if (/^\w[\w_]*:\s*/.test(line)) break;
    collected.push(line);
  }

  return collected.join('\n');
}

function parseAliases(frontmatter) {
  const block = getBlock(frontmatter, 'aliases');
  if (!block) return [];
  return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function parseKeyStudies(frontmatter) {
  const block = getBlock(frontmatter, 'key_studies');
  if (!block) return [];
  return block.split(/^\s*-\s+/m).filter(Boolean);
}

function parseKeyStudyIds(frontmatter) {
  const block = getBlock(frontmatter, 'keyStudyIds');
  if (!block) return [];
  return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function parseBacklog(md) {
  const rows = md.split('\n').filter((line) => /^\|\s*\d+\s*\|/.test(line));
  return rows.map((line) => {
    const cols = line.split('|').map((c) => c.trim());
    return {
      rank: cols[1],
      name: cols[2],
      slug: cols[3],
      status: cols[4],
      lastUpdated: cols[5],
      notes: cols[6],
    };
  });
}

/** Validates all dossiers of one language; returns the sorted file list. */
function validateDir(lang, dir) {
  if (!fs.existsSync(dir)) {
    issues.push(`${lang}: ingredient directory missing (${path.relative(root, dir)})`);
    return [];
  }
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mdx')).sort();
  const seenSlugs = new Set();
  const label = (file) => (lang === 'de' ? file : `${lang}/${file}`);

  for (const file of files) {
    const raw = read(path.join(dir, file));
    const frontmatter = parseFrontmatter(raw);

    if (!frontmatter) {
      issues.push(`${label(file)}: missing frontmatter`);
      continue;
    }

    const title = getStringField(frontmatter, 'title');
    const slug = getStringField(frontmatter, 'slug');
    const summary = getStringField(frontmatter, 'summary');
    const publishedAt = getField(frontmatter, 'publishedAt');
    const updatedAt = getField(frontmatter, 'updatedAt');
    const aliases = parseAliases(frontmatter);
    const keyStudies = parseKeyStudies(frontmatter);
    const keyStudyIds = parseKeyStudyIds(frontmatter);

    if (!title) issues.push(`${label(file)}: missing title`);
    if (!slug) issues.push(`${label(file)}: missing slug`);
    if (!summary) issues.push(`${label(file)}: missing summary`);
    if (!publishedAt) issues.push(`${label(file)}: missing publishedAt`);

    if (slug) {
      if (!/^[a-z0-9-]+$/.test(slug)) {
        issues.push(`${label(file)}: invalid slug '${slug}'`);
      }
      if (seenSlugs.has(slug)) {
        issues.push(`${label(file)}: duplicate slug '${slug}'`);
      }
      seenSlugs.add(slug);

      const expectedFile = `${slug}.mdx`;
      if (file !== expectedFile) {
        warnings.push(`${label(file)}: filename does not match slug (expected ${expectedFile})`);
      }
    }

    if (summary && summary.length > 200) {
      issues.push(`${label(file)}: summary too long (${summary.length}/200)`);
    }

    if (aliases.length === 0) {
      warnings.push(`${label(file)}: aliases array looks empty`);
    }

    if (keyStudies.length === 0 && keyStudyIds.length === 0) {
      issues.push(`${label(file)}: both key_studies and keyStudyIds are missing`);
    }

    for (const id of keyStudyIds) {
      if (!/^(pmid-\d+|studie-\d+|doi-.+)$/.test(id)) {
        warnings.push(`${label(file)}: keyStudyId '${id}' does not match expected study id patterns`);
      }
    }

    if (!updatedAt) {
      warnings.push(`${label(file)}: missing updatedAt`);
    }

    for (const study of keyStudies) {
      const hasPmid = /pmid:\s*"[^"]+"/.test(study);
      const hasUrl = /url:\s*"https?:\/\/[^"]+"/.test(study);
      if (!hasPmid && !hasUrl) {
        warnings.push(`${label(file)}: key_study missing PMID and URL`);
        break;
      }
    }
  }
  return files;
}

const deFiles = validateDir('de', dirs.de);
const enFiles = validateDir('en', dirs.en);

// DE/EN coverage: every German dossier should have an English counterpart and vice versa.
const deSlugs = new Set(deFiles.map((f) => f.replace(/\.mdx$/, '')));
const enSlugs = new Set(enFiles.map((f) => f.replace(/\.mdx$/, '')));
for (const slug of deSlugs) {
  if (!enSlugs.has(slug)) warnings.push(`coverage: '${slug}' has a German dossier but no English dossier`);
}
for (const slug of enSlugs) {
  if (!deSlugs.has(slug)) warnings.push(`coverage: '${slug}' has an English dossier but no German dossier`);
}

let backlog = [];
if (fs.existsSync(backlogPath)) {
  backlog = parseBacklog(read(backlogPath));
  const backlogSlugs = new Set(backlog.map((r) => r.slug));

  for (const row of backlog) {
    const exists = deSlugs.has(row.slug);
    if (row.status === 'done' && !exists) {
      issues.push(`backlog: ${row.slug} marked done but file is missing`);
    }
    if (exists && row.status !== 'done') {
      warnings.push(`backlog: ${row.slug} has file but status is '${row.status}'`);
    }
    if (row.status === 'done' && !row.lastUpdated) {
      warnings.push(`backlog: ${row.slug} marked done without last_updated`);
    }
  }

  for (const slug of deSlugs) {
    if (!backlogSlugs.has(slug)) {
      warnings.push(`backlog: missing row for existing file '${slug}'`);
    }
  }
} else {
  warnings.push(`backlog: ${path.relative(root, backlogPath)} not found, backlog consistency not checked`);
}

console.log(
  `Checked ${deFiles.length} German and ${enFiles.length} English ingredient files and ${backlog.length} backlog rows.\n`,
);

if (issues.length) {
  console.log('ERRORS:');
  for (const issue of issues) console.log(`- ${issue}`);
  console.log('');
}

if (warnings.length) {
  console.log('WARNINGS:');
  for (const warning of warnings) console.log(`- ${warning}`);
  console.log('');
}

if (!issues.length && !warnings.length) {
  console.log('No issues found.');
}

console.log(`Summary: ${issues.length} error(s), ${warnings.length} warning(s).`);

process.exit(issues.length ? 1 : 0);
