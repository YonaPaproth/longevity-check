import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

// Guards against German text in English content (issue #38). A line is suspicious when it holds two different
// German function words. Single hits are ignored, so short German phrases can still slip through.
const GERMAN = /(?<![\p{L}\d-])(der|das|und|oder|mit|für|von|ist|sind|nicht|eine?|einen|einem|einer|bei|aus|ohne|keine?|auf|zur|zum|wird|werden|sich|nur|sehr|aber|bis|durch|über|nach|vor|zu|als|auch)(?![\p{L}-])/giu;
// Publication titles, names and links legitimately stay in the original language.
const ORIGINAL_LANGUAGE_FIELD = /^\s*(?:- )?(title|authors|url):/;

const isGerman = (line) => !ORIGINAL_LANGUAGE_FIELD.test(line)
  && new Set((line.match(GERMAN) ?? []).map((w) => w.toLowerCase())).size >= 2;

test('german detector: flags German sentences, accepts English and original titles', () => {
  assert.ok(isGerman('Reines Pulver mit Geschmack für Schlaf'));
  assert.ok(!isGerman('Pure powder with a slightly sweet taste for sleep'));
  assert.ok(!isGerman('    title: "Vitamin D und Knochen: eine Übersicht"'));
});

test('English content files contain no German sentences', () => {
  const root = new URL('../src/content/en/', import.meta.url);
  const files = readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.mdx'));
  assert.ok(files.length > 400, `only ${files.length} English files found`);
  const findings = files.flatMap((file) => readFileSync(new URL(file, root), 'utf8').split('\n')
    .flatMap((line, i) => (isGerman(line) ? [`${file}:${i + 1}: ${line.trim().slice(0, 100)}`] : [])));
  assert.deepEqual(findings, [], 'Translate the English fields in data/sources/ and regenerate');
});
