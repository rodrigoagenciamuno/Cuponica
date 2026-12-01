/**
 * Tarefas de sincronização com a Rakuten, usadas pelos endpoints /api/cron/* e pelo agendador interno.
 *
 * Agendador interno: o cron do hPanel não disparava, então o próprio servidor roda as tarefas.
 * - um timer a cada 10 min (enquanto o processo Node estiver de pé);
 * - e, a cada visita (de pessoas ou robôs), no máximo uma checagem a cada 5 min.
 * A decisão de rodar vem do banco (última execução com sucesso em cron_runs) e um GET_LOCK do MySQL
 * impede duas execuções ao mesmo tempo, mesmo com mais de um processo.
 */
import { getPool, hasDatabase, query } from './db';
import { logCronRun } from './cronlog';
import { syncConversions, syncCoupons, syncPartnerships } from './rakuten';
import { pingIndexNow } from './indexnow';
import { syncLogos } from './logos';

export async function runSyncCupons(request?: Request) {
  let partnerships: unknown;
  try {
    const p = await syncPartnerships();
    if (p.newSlugs.length) await pingIndexNow(['/', '/lojas', ...p.newSlugs.map((s) => `/cupom-desconto/${s}`)]);
    partnerships = p;
  } catch (err: any) {
    console.error('[sync] parcerias falhou', err);
    partnerships = { error: String(err?.message || err) };
  }
  try {
    const result = await syncCoupons();
    const out = { ok: true, partnerships, ...result };
    console.log('[sync] sync-cupons', out);
    await logCronRun('sync-cupons', true, { partnerships, ...result }, request);
    return out;
  } catch (err: any) {
    console.error('[sync] sync-cupons falhou', err);
    await logCronRun('sync-cupons', false, String(err?.message || err), request);
    return { ok: false, error: String(err?.message || err) };
  }
}

export async function runSyncConversoes(days: number, request?: Request) {
  try {
    const result = await syncConversions(days);
    console.log('[sync] sync-conversoes', result);
    await logCronRun('sync-conversoes', true, result, request);
    return { ok: true, ...result };
  } catch (err: any) {
    console.error('[sync] sync-conversoes falhou', err);
    await logCronRun('sync-conversoes', false, String(err?.message || err), request);
    return { ok: false, error: String(err?.message || err) };
  }
}

export async function runSyncLogos(request?: Request) {
  try {
    const result = await syncLogos();
    console.log('[sync] logos', result);
    await logCronRun('logos', true, result, request);
    return { ok: true, ...result };
  } catch (err: any) {
    console.error('[sync] logos falhou', err);
    await logCronRun('logos', false, String(err?.message || err), request);
    return { ok: false, error: String(err?.message || err) };
  }
}

/* ---------- Agendador interno ---------- */
const SCHEDULE = [
  { job: 'sync-cupons', everyMin: 120, run: () => runSyncCupons() },
  { job: 'sync-conversoes', everyMin: 24 * 60, run: () => runSyncConversoes(14) },
  { job: 'logos', everyMin: 60, run: () => runSyncLogos() },
];
const RETRY_AFTER_FAIL_MIN = 30;
let lastCheck = 0;
let running = false;

async function minutesSince(job: string, okOnly: boolean): Promise<number> {
  const rows = await query<{ m: number | null }>(
    `SELECT TIMESTAMPDIFF(MINUTE, MAX(created_at), UTC_TIMESTAMP()) AS m FROM cron_runs WHERE job = ? ${okOnly ? 'AND ok = 1' : "AND summary <> 'chave errada'"}`,
    [job],
  );
  const m = rows[0]?.m;
  return m == null ? Infinity : Number(m);
}

async function checkSchedule(): Promise<void> {
  if (running || !hasDatabase() || !process.env.RAKUTEN_TOKEN_KEY) return;
  running = true;
  const conn = await getPool().getConnection();
  try {
    const [lock] = await conn.query("SELECT GET_LOCK('cuponica_sync', 0) AS got");
    if (!(lock as any[])[0]?.got) return; // outro processo está rodando
    try {
      for (const t of SCHEDULE) {
        const sinceOk = await minutesSince(t.job, true);
        const sinceAny = await minutesSince(t.job, false);
        if (sinceOk >= t.everyMin && sinceAny >= Math.min(t.everyMin, RETRY_AFTER_FAIL_MIN)) {
          console.log(`[sync] agendador interno: rodando ${t.job}`);
          await t.run();
        }
      }
    } finally {
      await conn.query("SELECT RELEASE_LOCK('cuponica_sync')");
    }
  } catch (err) {
    console.error('[sync] agendador interno falhou', err);
  } finally {
    conn.release();
    running = false;
  }
}

/** Chamado a cada requisição: no máximo uma checagem a cada 5 min, sem atrasar a resposta. */
export function scheduleTick(): void {
  const now = Date.now();
  if (now - lastCheck < 5 * 60_000) return;
  lastCheck = now;
  setTimeout(() => void checkSchedule(), 0);
}

// Timer próprio: roda mesmo sem visitas enquanto o processo estiver vivo. unref() não segura o processo.
const g = globalThis as any;
if (!g.__cuponicaScheduler) {
  g.__cuponicaScheduler = setInterval(() => scheduleTick(), 10 * 60_000);
  g.__cuponicaScheduler.unref?.();
  setTimeout(() => scheduleTick(), 60_000).unref?.();
}
