import type { APIRoute } from 'astro';
import { cronAuthorized } from '../../../lib/auth';
import { hasDatabase } from '../../../lib/db';
import { logCronRun } from '../../../lib/cronlog';
import { runSyncCupons } from '../../../lib/jobs';

/**
 * Também roda sozinho pelo agendador interno (src/lib/jobs.ts). Cron Job (hPanel), opcional: curl -s "https://cuponica.com.br/api/cron/sync-cupons?key=CRON_KEY"
 * Sincroniza as parcerias aprovadas (lojas) e depois o feed de cupons.
 */
export const GET: APIRoute = async ({ url, request }) => {
  if (!cronAuthorized(url)) {
    // Registra tentativas com chave (errada) para mostrar no admin: é o erro mais comum ao configurar o cron.
    if (url.searchParams.has('key')) await logCronRun('sync-cupons', false, 'chave errada', request);
    return new Response('forbidden', { status: 403 });
  }
  if (!hasDatabase()) return Response.json({ ok: false, error: 'Banco não configurado' }, { status: 500 });
  const out = await runSyncCupons(request);
  return Response.json(out, { status: out.ok ? 200 : 500 });
};
