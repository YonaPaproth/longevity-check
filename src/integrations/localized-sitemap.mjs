import { readFile } from 'node:fs/promises';
import sitemap from '@astrojs/sitemap';

/**
 * Reads the indexing signals of a built page. The <head> is the source of truth, so the sitemap cannot disagree
 * with the canonical and hreflang tags that crawlers see on the page.
 */
export function readSeoHead(html) {
  const head = html.split('</head>', 1)[0];
  const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
  const tags = head.match(/<(?:link|meta)\b[^>]*>/g) ?? [];
  const links = tags.filter((tag) => tag.startsWith('<link'));
  return {
    canonicals: links.filter((tag) => attr(tag, 'rel') === 'canonical').map((tag) => attr(tag, 'href')),
    noindex: tags.some((tag) => attr(tag, 'name') === 'robots' && /\bnoindex\b/.test(attr(tag, 'content') ?? '')),
    alternates: links
      .filter((tag) => attr(tag, 'rel') === 'alternate' && attr(tag, 'hreflang'))
      .map((tag) => ({ lang: attr(tag, 'hreflang'), url: attr(tag, 'href') })),
  };
}

/** Writes sitemap-de-*.xml and sitemap-en-*.xml under sitemap-index.xml, limited to indexable canonical pages. */
export default function localizedSitemap() {
  let outDir;
  const isEnglish = (item) => new URL(item.url).pathname.startsWith('/en/');

  return [
    {
      name: 'localized-sitemap-config',
      hooks: { 'astro:config:done': ({ config }) => { outDir = config.outDir; } },
    },
    sitemap({
      namespaces: { news: false, image: false, video: false },
      async serialize(item) {
        const file = new URL(`.${new URL(item.url).pathname}index.html`, outDir);
        const { canonicals, noindex, alternates } = readSeoHead(await readFile(file, 'utf8'));
        if (noindex || canonicals.length !== 1 || canonicals[0] !== item.url) return undefined;
        return { ...item, links: alternates };
      },
      chunks: {
        de: (item) => (isEnglish(item) ? undefined : item),
        en: (item) => (isEnglish(item) ? item : undefined),
      },
    }),
  ];
}
