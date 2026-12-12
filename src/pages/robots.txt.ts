import type { APIRoute } from 'astro';
import { site } from '../config';

export const GET: APIRoute = () =>
  new Response(
    [
      'User-agent: *',
      'Allow: /',
      'Disallow: /api/',
      'Disallow: /glance/',
      'Disallow: /media/gallery/original/',
      'Disallow: /media/gallery/raw/',
      'Disallow: /media/library/file/',
      '',
      `Sitemap: ${new URL('/sitemap.xml', site.url)}`,
      '',
    ].join('\n'),
    { headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
  );
