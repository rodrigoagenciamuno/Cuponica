/**
 * Logos das lojas. A Rakuten não fornece logo, então buscamos o ícone oficial no site da loja:
 * apple-touch-icon (quadrado, ~180 px, é o ícone que o celular usa) ou o maior ícone declarado no HTML,
 * e por último o serviço de favicons do Google. O arquivo fica no banco (store_logos) e é servido em
 * /logo/{id}, para não depender do site da loja a cada visita. Logo colocado à mão no admin tem prioridade.
 */
import { exec, query } from './db';
import { clearCache } from './data';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_BYTES = 500_000;

async function fetchWithTimeout(url: string, ms = 8000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, redirect: 'follow', signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

/** Candidatos a ícone declarados no HTML, do melhor para o pior. */
export function iconCandidates(html: string, baseUrl: string): string[] {
  const out: { url: string; score: number }[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const rel = (tag.match(/\brel\s*=\s*["']?([^"'>]+)/i)?.[1] || '').toLowerCase();
    const href = tag.match(/\bhref\s*=\s*["']?([^"'\s>]+)/i)?.[1];
    if (!href || !/icon/.test(rel) || /mask-icon/.test(rel)) continue;
    const sizes = tag.match(/\bsizes\s*=\s*["']?(\d+)x\d+/i)?.[1];
    let score = sizes ? Number(sizes) : 32;
    if (/apple-touch-icon/.test(rel)) score += 1000;
    if (/\.svg(\?|$)/i.test(href)) score -= 2000; // SVG pode não ter fundo/tamanho definido
    if (score > 1600) score = 1600;
    try {
      out.push({ url: new URL(href.replace(/&amp;/g, '&'), baseUrl).href, score });
    } catch { /* href inválido */ }
  }
  return out.sort((a, b) => b.score - a.score).map((c) => c.url);
}

async function download(url: string): Promise<{ mime: string; data: Buffer } | null> {
  try {
    const res = await fetchWithTimeout(url);
    if (!res.ok) return null;
    const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(png|jpeg|jpg|webp|gif|x-icon|vnd\.microsoft\.icon|svg\+xml)$/.test(mime)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 300 || buf.length > MAX_BYTES) return null; // vazio/placeholder ou grande demais
    return { mime, data: buf };
  } catch {
    return null;
  }
}

export async function findLogo(websiteUrl: string): Promise<{ mime: string; data: Buffer; source: string } | null> {
  let origin: string;
  try {
    origin = new URL(websiteUrl).origin;
  } catch {
    return null;
  }
  const candidates: string[] = [];
  try {
    const res = await fetchWithTimeout(websiteUrl);
    if (res.ok) {
      const html = (await res.text()).slice(0, 400_000);
      candidates.push(...iconCandidates(html, res.url || websiteUrl));
    }
  } catch { /* site fora do ar ou bloqueando: segue para os padrões */ }
  candidates.push(`${origin}/apple-touch-icon.png`, `${origin}/apple-touch-icon-precomposed.png`);
  const host = new URL(origin).hostname;
  candidates.push(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`);

  for (const url of [...new Set(candidates)].slice(0, 8)) {
    const img = await download(url);
    if (img) return { ...img, source: url };
  }
  return null;
}

/** Busca logo para lojas ativas que ainda não têm (nem logo manual). Limita por execução. */
export async function syncLogos(limit = 40): Promise<{ checked: number; found: number; missing: string[] }> {
  const stores = await query<{ id: number; name: string; website_url: string }>(
    `SELECT s.id, s.name, s.website_url FROM stores s
     LEFT JOIN store_logos l ON l.store_id = s.id
     WHERE s.active = 1 AND s.network <> 'demo' AND l.store_id IS NULL
       AND (s.logo_url IS NULL OR s.logo_url = '')
       AND s.website_url LIKE 'http%'
     ORDER BY s.id LIMIT ?`,
    [limit],
  );
  let found = 0;
  const missing: string[] = [];
  for (const s of stores) {
    const logo = await findLogo(s.website_url);
    if (!logo) {
      missing.push(s.name);
      continue;
    }
    await exec(
      'INSERT INTO store_logos (store_id, mime, data, source_url) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE mime=VALUES(mime), data=VALUES(data), source_url=VALUES(source_url)',
      [s.id, logo.mime, logo.data, logo.source.slice(0, 500)],
    );
    await exec("UPDATE stores SET logo_url=? WHERE id=? AND (logo_url IS NULL OR logo_url='')", [`/logo/${s.id}`, s.id]);
    found++;
  }
  if (found) clearCache();
  return { checked: stores.length, found, missing };
}
