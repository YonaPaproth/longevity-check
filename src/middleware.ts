import { defineMiddleware } from 'astro:middleware';

/**
 * Links in templates and MDX are written without a trailing slash, but canonical URLs have one. Normalise internal
 * page links in the rendered HTML so crawlers only see canonical URLs instead of following a redirect per link.
 * File links (last segment contains a dot), protocol-relative URLs and template placeholders are left alone.
 */
const INTERNAL_LINK = /(<a\b[^>]*?\shref=")(\/(?!\/)[^"?#]*[^"?#/])(?=["?#])/g;

export const onRequest = defineMiddleware(async (_context, next) => {
  const response = await next();
  if (!response.headers.get('content-type')?.includes('text/html')) return response;

  const html = (await response.text()).replace(INTERNAL_LINK, (match, before: string, path: string) =>
    /[.$]/.test(path.slice(path.lastIndexOf('/'))) ? match : `${before}${path}/`,
  );
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(html, { status: response.status, statusText: response.statusText, headers });
});
