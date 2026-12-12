import type { APIRoute } from 'astro';
import { site, nav } from '../config';

export const GET: APIRoute = () => {
  const urls = nav.map((item) => `  <url><loc>${new URL(item.href, site.url)}</loc></url>`).join('\n');
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { 'Content-Type': 'application/xml; charset=utf-8' } },
  );
};
