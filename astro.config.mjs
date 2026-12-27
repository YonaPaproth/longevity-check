import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import localizedSitemap from './src/integrations/localized-sitemap.mjs';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  // Set gfm explicitly: Astro 6.4 no longer supplies a default for it, so
  // @astrojs/mdx 5 would otherwise render Markdown tables as raw text.
  integrations: [mdx({ gfm: true }), localizedSitemap()],
  vite: {
    plugins: [tailwindcss()],
  },
  site: 'https://mikroscore.com',
});
