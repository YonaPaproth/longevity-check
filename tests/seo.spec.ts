import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { readSeoHead } from '../src/integrations/localized-sitemap.mjs';
import { CLAIM_PAIRS } from '../src/lib/hreflang';

// Static checks of the build output in dist/ (run `pnpm build` first). No browser is involved.
const SITE = 'https://mikroscore.com';

/** Pages without a counterpart in the other language. Extend only when a page is intentionally monolingual. */
const SINGLE_LANGUAGE = [
  /^\/(datenschutz|impressum|interaktions-check)\/$/,
  /^\/produkte\/kategorie\/[^/]+\/$/,
  /^\/research-review\/2026-06-06\/$/,
  /^\/en\/products\/ksm-66-ashwagandha-ixora\/$/,
];

type Page = ReturnType<typeof readSeoHead> & { path: string; lang?: string; links: string[] };

const pages = new Map<string, Page>();
for (const file of readdirSync('dist', { recursive: true, encoding: 'utf8' })) {
  if (!file.endsWith('.html')) continue;
  const html = readFileSync(`dist/${file}`, 'utf8');
  const path = '/' + file.replaceAll('\\', '/').replace(/index\.html$/, '');
  pages.set(path, {
    path,
    ...readSeoHead(html),
    lang: html.match(/<html[^>]*\slang="([^"]*)"/)?.[1],
    links: [...html.matchAll(/<a\b[^>]*?\shref="(\/(?!\/)[^"?#]*)/g)].map((m) => m[1]),
  });
}
const indexable = [...pages.values()].filter((page) => !page.noindex);
const languageOf = (path: string) => (path.startsWith('/en/') ? 'en' : 'de');

function readSitemap(name: string) {
  const xml = readFileSync(`dist/${name}`, 'utf8');
  return [...xml.matchAll(/<url>(.*?)<\/url>/gs)].map(([, entry]) => ({
    url: entry.match(/<loc>([^<]*)<\/loc>/)![1],
    alternates: [...entry.matchAll(/<xhtml:link rel="alternate" hreflang="([^"]*)" href="([^"]*)"\/>/g)]
      .map(([, lang, url]) => ({ lang, url })),
  }));
}

test('every indexable page has one self-referencing canonical with a trailing slash', () => {
  expect(indexable.length).toBeGreaterThan(1000);
  const wrong = indexable.filter(({ path, canonicals, lang }) =>
    !path.endsWith('/') || canonicals.length !== 1 || canonicals[0] !== SITE + path || lang !== languageOf(path));
  expect(wrong.map((page) => page.path)).toEqual([]);
});

test('only the 404 page and the redirect page are noindex', () => {
  const noindex = [...pages.values()].filter((page) => page.noindex).map((page) => page.path);
  expect(noindex.sort()).toEqual(['/404.html', '/vegan-supplement-check/']);
});

test('hreflang pairs are complete, reciprocal and point to existing pages', () => {
  const problems: string[] = [];
  for (const { path, alternates } of indexable) {
    if (alternates.length === 0) {
      if (!SINGLE_LANGUAGE.some((pattern) => pattern.test(path))) problems.push(`${path}: no translation linked`);
      continue;
    }
    const [de, en, fallback] = alternates;
    if (alternates.map((a) => a.lang).join() !== 'de,en,x-default' || fallback.url !== de.url) {
      problems.push(`${path}: expected de, en and x-default (= de)`);
      continue;
    }
    if (alternates.find((a) => a.lang === languageOf(path))!.url !== SITE + path) problems.push(`${path}: no self-reference`);
    for (const { lang, url } of [de, en]) {
      const target = pages.get(url.replace(SITE, ''));
      if (!target || target.noindex) problems.push(`${path}: ${url} is not an indexable page`);
      else if (languageOf(target.path) !== lang) problems.push(`${path}: ${url} is not in language ${lang}`);
      else if (JSON.stringify(target.alternates) !== JSON.stringify(alternates)) problems.push(`${path}: ${url} does not link back`);
    }
  }
  expect(problems).toEqual([]);
});

test('single-language exceptions are still accurate', () => {
  for (const pattern of SINGLE_LANGUAGE) {
    const matches = indexable.filter((page) => pattern.test(page.path));
    expect(matches.length, `${pattern} matches no page`).toBeGreaterThan(0);
    expect(matches.filter((page) => page.alternates.length > 0).map((page) => page.path)).toEqual([]);
  }
});

test('claim pairs name the same ingredient in both languages', () => {
  const ingredient = (path: string) => readFileSync(path, 'utf8').match(/^ingredient:\s*(.*)$/m)?.[1];
  for (const [de, en] of CLAIM_PAIRS) {
    expect(ingredient(`src/content/en/claims/${en}.mdx`), `${de} / ${en}`).toBe(ingredient(`src/content/claims/${de}.mdx`));
  }
  expect(new Set(CLAIM_PAIRS.flat()).size).toBe(CLAIM_PAIRS.length * 2);
});

test('sitemap index lists one German and one English sitemap that match the pages', () => {
  const index = readFileSync('dist/sitemap-index.xml', 'utf8');
  expect([...index.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])).toEqual([
    `${SITE}/sitemap-de-0.xml`, `${SITE}/sitemap-en-0.xml`,
  ]);
  for (const lang of ['de', 'en']) {
    const entries = readSitemap(`sitemap-${lang}-0.xml`);
    const expected = indexable.filter((page) => languageOf(page.path) === lang);
    expect(entries.map((e) => e.url).sort()).toEqual(expected.map((page) => SITE + page.path).sort());
    const mismatched = entries.filter(({ url, alternates }) =>
      JSON.stringify(alternates) !== JSON.stringify(pages.get(url.replace(SITE, ''))!.alternates));
    expect(mismatched.map((e) => e.url)).toEqual([]);
  }
  expect(readFileSync('dist/robots.txt', 'utf8')).toContain(`Sitemap: ${SITE}/sitemap-index.xml`);
});

test('internal page links use the canonical trailing slash', () => {
  const wrong = new Set([...pages.values()].flatMap((page) => page.links)
    .filter((link) => !link.endsWith('/') && !/[.$]/.test(link.slice(link.lastIndexOf('/')))));
  expect([...wrong]).toEqual([]);
});

test('Vercel redirects slashless page URLs only', () => {
  const { redirects } = JSON.parse(readFileSync('vercel.json', 'utf8'));
  const rule = redirects.find((r: { destination: string }) => r.destination === '/:path/');
  const pattern = new RegExp(`^/${rule.source.slice('/:path'.length)}$`);
  expect(rule.statusCode).toBe(308);
  for (const path of ['/en', '/wirkstoffe/magnesium', '/en/products/thorne-magnesium-bisglycinate']) expect(path).toMatch(pattern);
  for (const path of [
    '/', '/en/', '/wirkstoffe/magnesium/', '/data/v1/de.json', '/data/wirkstoffe.json', '/en/stack-builder.json',
    '/sitemap-index.xml', '/robots.txt', '/_vercel/insights/view', '/.well-known/security',
  ]) expect(path).not.toMatch(pattern);
});
