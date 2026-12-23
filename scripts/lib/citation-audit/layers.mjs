// Collects, for one ingredient dossier, everything each data layer says about its studies.
// Layers (in the order data flows): ingredient YAML -> study registry -> generated MDX -> knowledge graph -> API.
// Purely local and deterministic. The API layer is computed with the real resolver (src/lib/evidence.ts) so it cannot
// drift from the production route; the registry is indexed exactly as src/pages/data/v1/[locale].json.ts does.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { proseCitations, refToPmid } from './normalize.mjs';
import { resolveStudies } from '../../../src/lib/evidence.ts';

const matter = createRequire(import.meta.url)('gray-matter');
const readJson = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);

export function loadRegistry(root) {
  const dir = path.join(root, 'data/sources/studies');
  const map = new Map();
  if (!fs.existsSync(dir)) return map;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort()) {
    const { data } = matter.read(path.join(dir, file));
    map.set(String(data.id), data);
  }
  return map;
}

function readMdx(root, locale, slug) {
  const file = path.join(root, locale === 'en' ? 'src/content/en/ingredients' : 'src/content/ingredients', `${slug}.mdx`);
  if (!fs.existsSync(file)) return { present: false, file: path.relative(root, file), studies: [], keyStudyIds: null, prose: [] };
  const { data, content } = matter.read(file);
  return {
    present: true,
    file: path.relative(root, file),
    keyStudyIds: data.keyStudyIds ?? null,
    studies: (data.key_studies ?? []).map((s) => ({
      pmid: s.pmid ? String(s.pmid) : null, title: s.title ?? '', authors: s.authors ?? '', year: s.year ?? null, finding: s.finding ?? '', url: s.url ?? null,
    })),
    raw: data.key_studies ?? [],
    prose: proseCitations(content),
  };
}

export function collectLayers(root, slug, registry = loadRegistry(root)) {
  const yamlFile = path.join(root, 'data/sources/ingredients', `${slug}.yaml`);
  if (!fs.existsSync(yamlFile)) throw new Error(`No ingredient source for "${slug}": ${yamlFile}`);
  const src = matter.read(yamlFile).data;

  const keyStudies = (src.key_studies ?? []).map((k) => ({
    ref: k.ref ?? null,
    pmid: refToPmid(k.ref) ?? (k.pmid ? String(k.pmid) : null),
    targets: [...(k.targets ?? [])],
    finding: { de: k.finding?.de ?? '', en: k.finding?.en ?? '' },
    inline: k.ref ? null : { title: k.title, authors: k.authors, year: k.year },
  }));
  const studyRelations = (src.relations ?? [])
    .filter((r) => r.relation === 'basiert_auf_studie')
    .map((r) => ({ target: r.target, pmid: refToPmid(r.target), source: r.source ?? '' }));

  const mdx = { de: readMdx(root, 'de', slug), en: readMdx(root, 'en', slug) };

  const kgRel = readJson(path.join(root, 'data/relations/by-entity', `${slug}.json`));
  const kgRelations = (kgRel?.relations ?? [])
    .filter((r) => String(r.target).startsWith('studie-'))
    .map((r) => ({ relation: r.relation, target: r.target, pmid: refToPmid(r.target), source: r.source ?? '' }));

  const proseYaml = {
    de: proseCitations(src.locales?.de?.body),
    en: proseCitations(src.locales?.en?.body),
  };

  const pmids = [...new Set([
    ...proseYaml.de.map((c) => c.pmid), ...proseYaml.en.map((c) => c.pmid), ...mdx.de.prose.map((c) => c.pmid), ...mdx.en.prose.map((c) => c.pmid),
    ...keyStudies.map((k) => k.pmid), ...studyRelations.map((r) => r.pmid), ...kgRelations.map((r) => r.pmid),
    ...mdx.de.studies.map((s) => s.pmid), ...mdx.en.studies.map((s) => s.pmid),
  ].filter(Boolean))].sort((a, b) => Number(a) - Number(b));

  const entities = {};
  const reverse = {};
  for (const p of pmids) {
    entities[p] = readJson(path.join(root, 'data/entities/studies', `studie-${p}.json`));
    const rel = readJson(path.join(root, 'data/relations/by-entity', `studie-${p}.json`));
    reverse[p] = { present: !!rel, untersucht: (rel?.relations ?? []).filter((r) => r.relation === 'untersucht').map((r) => r.target).sort() };
  }

  const api = {};
  for (const locale of ['de', 'en']) {
    api[locale] = mdx[locale].present ? resolveStudies(registry, mdx[locale].keyStudyIds, mdx[locale].raw) : [];
  }

  const registryRows = {};
  for (const p of pmids) registryRows[p] = registry.get(`pmid-${p}`) ?? null;

  return { slug, pmids, yaml: { file: path.relative(root, yamlFile), keyStudies, studyRelations, prose: proseYaml }, registry: registryRows, mdx, kg: { relations: kgRelations, entities, reverse }, api };
}
