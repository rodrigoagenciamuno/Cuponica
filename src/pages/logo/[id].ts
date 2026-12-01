import type { APIRoute } from 'astro';
import { hasDatabase, query } from '../../lib/db';

/** Logo de loja guardado no banco (ver src/lib/logos.ts). */
export const GET: APIRoute = async ({ params }) => {
  const id = Number(params.id);
  if (!hasDatabase() || !Number.isInteger(id) || id <= 0) return new Response('not found', { status: 404 });
  const rows = await query<{ mime: string; data: Buffer }>('SELECT mime, data FROM store_logos WHERE store_id = ?', [id]);
  if (!rows[0] || !rows[0].data?.length) return new Response('not found', { status: 404 });
  return new Response(new Uint8Array(rows[0].data), {
    headers: {
      'Content-Type': rows[0].mime,
      'Cache-Control': 'public, max-age=86400, s-maxage=604800',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
};
