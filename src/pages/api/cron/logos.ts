import type { APIRoute } from 'astro';
import { cronAuthorized } from '../../../lib/auth';
import { hasDatabase } from '../../../lib/db';
import { runSyncLogos } from '../../../lib/jobs';

/** Busca logos das lojas que ainda não têm. Também roda sozinho pelo agendador interno, a cada 1h. */
export const GET: APIRoute = async ({ url, request }) => {
  if (!cronAuthorized(url)) return new Response('forbidden', { status: 403 });
  if (!hasDatabase()) return Response.json({ ok: false, error: 'Banco não configurado' }, { status: 500 });
  const out = await runSyncLogos(request);
  return Response.json(out, { status: out.ok ? 200 : 500 });
};
