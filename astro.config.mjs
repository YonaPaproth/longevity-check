import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import localizedSitemap from './src/integrations/localized-sitemap.mjs';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  integrations: [mdx(), localizedSitemap()],
  vite: {
    plugins: [tailwindcss()],
  },
  site: 'https://mikroscore.com',
});
