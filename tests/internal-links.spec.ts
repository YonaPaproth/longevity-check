import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';

const SITE = 'https://mikroscore.com';

// Reads the build output that `pnpm preview` serves. Links created by client-side scripts are not covered.
test('no internal link in the build points to a missing page', () => {
  test.skip(test.info().project.name !== 'chromium', 'Static check, one run is enough');

  const files = new Set(readdirSync('dist', { recursive: true }).map(f => String(f).replaceAll('\\', '/')));
  const pages = [...files].filter(f => f.endsWith('.html'));
  expect(pages.length).toBeGreaterThan(100);

  const broken = new Map<string, string>();
  for (const page of pages) {
    const html = readFileSync(`dist/${page}`, 'utf-8').replace(/<script\b[\s\S]*?<\/script>/g, '');
    for (const [, href] of html.matchAll(/<a\b[^>]*?\shref="([^"]*)"/g)) {
      const url = new URL(href.replaceAll('&amp;', '&'), `${SITE}/${page.replace(/index\.html$/, '')}`);
      if (url.origin !== SITE) continue;
      const path = decodeURIComponent(url.pathname).replace(/^\/|\/$/g, '');
      const candidates = path ? [path, `${path}.html`, `${path}/index.html`] : ['index.html'];
      // A bare directory is not a page, so only files with an extension count as a direct hit.
      if (!candidates.some(c => /\.[a-z0-9]+$/i.test(c) && files.has(c))) broken.set(url.pathname, page);
    }
  }
  expect([...broken].map(([link, page]) => `${link} (on ${page})`)).toEqual([]);
});
