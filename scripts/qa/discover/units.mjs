// Turns published pages into review units (#44). One unit holds one body of evidence and every claim that rests on it, so
// a paper is read once and an error is seen in all its places. Each claim keeps its own id and gets its own answer.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { sha256 } from '../benchmark/config.mjs';
import { shownStatement } from '../claims.mjs';

const matter = createRequire(import.meta.url)('gray-matter');
export const LIMITS = { claims: 20, products: 2, excerpt: 5000, bytes: 110_000 };
const SAFETY = /sicher|nebenwirk|kontraindik|wechselwirk|schwanger|stillzeit|vorsicht|warn|risik|toxi|überdos|höchstmenge|\bBfR\b|safe|side effect|adverse|contraindic|interact|pregnan|breastfe|caution|risk|toxic|overdos|upper (?:intake )?level/i;
const DOSE = /dosier|dosis|dosen|einnahme|dosage|\bdos(?:e|es|ing)\b|\d\s?(?:mg|µg|μg|mcg|IU|IE)\b/i;
export const topicOf = (heading, text) => (SAFETY.test(heading) || SAFETY.test(text) ? 'safety' : DOSE.test(heading) || DOSE.test(text) ? 'dose' : 'efficacy');

/** Paragraphs, list items and table rows with the heading above them. Nothing is dropped except headings, rules and comments. */
export function blocks(body) {
  const out = []; let heading = '', open = [];
  const close = () => { const text = open.join(' ').trim(); open = []; if (/\p{L}{3}/u.test(text)) out.push({ heading, text }); };
  for (const line of body.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n')) {
    const s = line.trim(), h = /^#{1,6}\s+(.*)/.exec(s);
    if (h) { close(); heading = h[1]; }
    else if (!s || /^(?:-{3,}|\|[\s:|-]+\|)$/.test(s)) close();
    else if (/^(?:[-*+]\s|\d+\.\s|\||>)/.test(s)) { close(); open = [s.replace(/^(?:[-*+]|\d+\.|>)\s+/, '')]; if (s.startsWith('|')) close(); }
    else open.push(s);
  }
  close();
  return out;
}
const hash = (...x) => sha256(JSON.stringify(x));
export const claim = (id, topic, text) => ({ id, topic, ...text, sha256: hash(text.de ?? null, text.en ?? null) });
const surname = (authors) => /^[\p{L}'’-]+(?: [\p{L}'’-]{4,})*/u.exec(String(authors ?? '').trim())?.[0] ?? '';
/** The studies of the page that a text names by link or by first author. */
export const named = (text, studies) => studies.filter((s) => (s.pmid && text.includes(String(s.pmid))) || (surname(s.authors).length > 3 && !/^various/i.test(s.authors) && new RegExp(`(?<!\\p{L})${surname(s.authors)}(?!\\p{L})`, 'u').test(text)));

/** Splits a long list. German and English parts of the same stretch of the page stay together. */
export function chunk(claims, size = LIMITS.claims) {
  const n = Math.ceil(claims.length / size); if (n < 2) return claims.length ? [claims] : [];
  const parts = Array.from({ length: n }, () => []), kinds = Map.groupBy(claims, (c) => (c.de === undefined ? 'en' : c.en === undefined ? 'de' : 'both'));
  for (const list of kinds.values()) list.forEach((c, i) => parts[Math.floor((i * n) / list.length)].push(c));
  return parts.filter((p) => p.length);
}
/** The start of a publication. A shortened text says so, because "not reported" means less there. */
const cut = (doc, max) => { let size = 0; const passages = doc.passages.filter((p, i) => { size += Buffer.byteLength(p.text) + 24; return i < 2 || size <= max; }); return passages.length < doc.passages.length ? { ...doc, passages, access: 'excerpt' } : doc; };
const excerpt = (doc) => cut(doc, LIMITS.excerpt);
const source = ({ id, title, access, passages }) => ({ id, title, access, passages });
const own = (id, title, lines) => ({ id, title, access: 'own-text', passages: lines.map((text, i) => ({ id: `P${i + 1}`, text })) });

const yaml = (file) => matter(`---\n${fs.readFileSync(file, 'utf8').replace(/^---\r?\n/, '').replace(/\r?\n---\s*$/, '')}\n---\n`).data;
const RELATIONS = { kontraindiziert_bei: 'Contraindicated in', hat_interaktion_mit: 'Interacts with', hat_nebenwirkung: 'Side effect' };
/** German and English lists are paired only if they have the same length; otherwise each text stands alone. */
const pair = (de, en, id, topic) => (Array.isArray(de) || Array.isArray(en)
  ? ((de ?? []).length === (en ?? []).length ? de.map((d, i) => claim(`${id}:${i + 1}`, topic(d, en[i]), { de: d, en: en[i] })) : [...(de ?? []).map((d, i) => claim(`${id}:de:${i + 1}`, topic(d), { de: d })), ...(en ?? []).map((e, i) => claim(`${id}:en:${i + 1}`, topic(e), { en: e }))])
  : de || en ? [claim(id, topic(de ?? '', en ?? ''), { ...(de ? { de } : {}), ...(en ? { en } : {}) })] : []);

/**
 * @param document reads a publication, see literature.mjs   @param extra official documents for a dossier: { slug: ['pmid:1'] }
 * @returns { units, skipped } `skipped` names products that only contain the ingredient and belong to another dossier
 */
export async function buildUnits({ root, dossiers, document, extra = {} }) {
  const at = (...p) => path.join(root, ...p), page = (...p) => matter(fs.readFileSync(at('src/content', ...p), 'utf8')), units = [], skipped = [];
  const products = fs.readdirSync(at('data/sources/products')).filter((f) => f.endsWith('.yaml')).sort().map((f) => yaml(at('data/sources/products', f)));
  const rubric = /### evidenceForIngredient\n([\s\S]*?)\n###/.exec(fs.readFileSync(at('AGENTS.md'), 'utf8'))?.[1].split('\n').filter((l) => /^\| \d/.test(l)) ?? [];
  for (const slug of dossiers) {
    const [de, en] = [page('ingredients', `${slug}.mdx`), page('en/ingredients', `${slug}.mdx`)], studies = en.data.key_studies ?? [], docs = new Map();
    const read = async (id) => { if (!docs.has(id)) docs.set(id, await document(id)); return docs.get(id); };
    const add = (kind, part, claims, sources, more = {}) => { if (claims.length) units.push({ id: [slug, kind, ...part].join(':'), dossier: slug, kind, claims, sources: sources.filter(Boolean).map(source), ...more }); };

    const text = [['de', de], ['en', en]].flatMap(([locale, p]) => { const seen = new Map(); return blocks(p.content).map(({ heading, text: t }) => {
      const key = hash(t).slice(0, 8), n = (seen.get(key) ?? 0) + 1; seen.set(key, n);
      return { ...claim(`${slug}:${locale}:${key}${n > 1 ? `-${n}` : ''}`, topicOf(heading, t), { [locale]: t }), heading, named: named(t, studies) };
    }); });
    const bare = ({ named: _, ...c }) => c;
    for (const [i, s] of studies.entries()) {
      const d = de.data.key_studies[i], doc = s.pmid ? await read(`pmid:${s.pmid}`) : null, statement = shownStatement({ de: d.finding, en: s.finding, study: s });
      add('study', [String(i + 1)], [claim(`${slug}:study:${i + 1}`, 'efficacy', statement), ...text.filter((c) => c.named.length === 1 && c.named[0] === s).map(bare)], [doc && cut(doc, LIMITS.bytes)], { study: { title: s.title, authors: s.authors, year: s.year, pmid: s.pmid ?? null }, ingredient: { de: de.data.title, en: en.data.title, aliases: [...(de.data.aliases ?? []), ...(en.data.aliases ?? [])] } });
    }
    const relations = JSON.parse(fs.readFileSync(at('data/relations/by-entity', `${slug}.json`), 'utf8')).relations ?? [], uses = relations.filter((r) => r.relation === 'wird_eingesetzt_fuer').map((r) => r.target);
    const field = (name, topic, value) => (value === undefined || value === '' ? [] : [claim(`${slug}:field:${name}`, topic, { en: value })]);
    const fields = [
      ...field('safety_rating', 'safety', en.data.safety_rating && `Safety rating shown on the page: ${en.data.safety_rating}`), ...field('typical_dose_mg', 'dose', en.data.typical_dose_mg && `Typical daily dose shown on the page: ${en.data.typical_dose_mg} mg`),
      ...pair(de.data.efsa_notes, en.data.efsa_notes, `${slug}:field:efsa_notes`, () => 'safety'),
      ...relations.filter((r) => RELATIONS[r.relation]).map((r) => claim(`${slug}:graph:${r.relation}:${r.target}`, 'safety', { en: `${RELATIONS[r.relation]}: ${r.target}${typeof r.note === 'string' ? ` (${r.note})` : ''}` })),
      ...pair(de.data.summary, en.data.summary, `${slug}:field:summary`, () => 'efficacy'), ...pair(de.data.evidenceSummary, en.data.evidenceSummary, `${slug}:field:evidenceSummary`, () => 'efficacy'),
      ...field('uses', 'efficacy', uses.length ? `Knowledge graph says it is used for: ${uses.join(', ')}` : undefined),
    ];
    const abstracts = [...docs.values()].filter(Boolean).map(excerpt), official = []; for (const id of extra[slug] ?? []) { const doc = await read(id); if (doc) official.push(excerpt(doc)); }
    const loose = [...fields, ...text.filter((c) => c.named.length !== 1).map(bare)], care = loose.filter((c) => c.topic !== 'efficacy');
    chunk(care).forEach((c, i) => add('safety', [String(i + 1)], c, [...official, ...abstracts]));
    chunk(loose.filter((c) => c.topic === 'efficacy')).forEach((c, i) => add('efficacy', [String(i + 1)], c, abstracts));

    const guide = own(`page:${slug}`, 'Our own ingredient page. It shows contradictions between our pages and is no evidence.', [...care, ...text.filter((c) => c.topic !== 'efficacy' && c.named.length === 1)].filter((c) => c.en).map((c) => c.en));
    const mine = products.filter((p) => p.meta.ingredient === slug);
    skipped.push(...products.filter((p) => p.meta.ingredient !== slug && (p.meta.containedIngredients ?? []).some((c) => c.slug === slug)).map((p) => p.id));
    for (let i = 0; i < mine.length; i += LIMITS.products) {
      const claims = mine.slice(i, i + LIMITS.products).flatMap((p) => {
        const id = `product:${p.id}`, l = p.locales, m = p.meta, topic = (...t) => (topicOf('', t.join(' ')) === 'safety' ? 'safety' : 'product'), rating = p.ratings?.evidenceForIngredient;
        return [
          claim(`${id}:label`, 'dose', { en: `${m.title}. Shown amount per serving: ${m.doseMg ? `${m.doseMg} mg` : 'not stated'}. One serving every ${m.servingIntervalDays ?? 1} day(s).${p.safetyCap ? ` Safety rule applied: ${p.safetyCap.rule}.` : ''}` }),
          ...(rating ? [claim(`${id}:evidence`, 'product', { de: `Evidenz ${rating.score}/10. ${rating.explanation?.de ?? ''}`, en: `Evidence ${rating.score}/10. ${rating.explanation?.en ?? ''}` })] : []),
          ...['summary', 'verdictNote'].flatMap((k) => pair(l.de?.[k], l.en?.[k], `${id}:${k}`, topic)), ...['description', 'pros', 'cons', 'usage'].flatMap((k) => pair(l.de?.body?.[k], l.en?.body?.[k], `${id}:${k}`, k === 'usage' ? () => 'dose' : topic)),
        ];
      });
      add('product', [String(i / LIMITS.products + 1)], claims, [...official, guide, own('rule:evidence-score', 'Our rule for the evidence score', rubric), ...abstracts]);
    }
  }
  return { units, skipped: [...new Set(skipped)].filter((id) => !units.some((u) => u.claims.some((c) => c.id.startsWith(`product:${id}:`)))) };
}
