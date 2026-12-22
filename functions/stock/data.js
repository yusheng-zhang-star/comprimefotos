// Cloudflare Pages Function —— /stock/data
// 只读数据出口：归档、资金面、股票池，以及 xpg30 专属最新/归档。
//   GET /stock/data?key=xpg30/candidates.json
//   GET /stock/data?strategy=xpg30&date=2026-12-21
// 白名单与 publish.js 对应；只读、no-store，不存在的键直接 404。

const PINGDING_KEY_RE = /^(candidates\.json|history\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/[0-9]{4}\.json|flow\/[0-9]{4}-[0-9]{2}-[0-9]{2}\.json|pool\/latest\.json)$/;
const XPG30_KEY_RE = /^(?:xpg30|xpg30plus|fundbuy)\/(candidates\.json|history\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/[0-9]{4}\.json)$/;
const STRATEGIES = new Set(['pingding', 'xpg30', 'xpg30plus', 'fundbuy']);
const HISTORY_BASE = {
  pingding: 'stock',
  xpg30: 'stock/xpg30',
  xpg30plus: 'stock/xpg30plus',
  fundbuy: 'stock/fundbuy',
};

const BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
};

function allowedKey(key) {
  return PINGDING_KEY_RE.test(key) || XPG30_KEY_RE.test(key);
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...BASE, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' } });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { ...BASE, Allow: 'GET, HEAD, OPTIONS' } });
  }

  const url = new URL(request.url);
  const strategy = (url.searchParams.get('strategy') || 'pingding').trim();
  if (!STRATEGIES.has(strategy)) {
    return new Response(JSON.stringify({ ok: false, error: 'unknown strategy' }), { status: 400, headers: BASE });
  }

  // 列某日归档：date=YYYY-MM-DD；xpg30 必须显式传 strategy=xpg30。
  const listDate = (url.searchParams.get('date') || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(listDate)) {
    const r2l = env && env.STOCK_R2;
    if (!r2l || typeof r2l.list !== 'function') {
      return new Response(JSON.stringify({ ok: false, error: 'STOCK_R2 missing' }), { status: 500, headers: BASE });
    }
    const prefix = `${HISTORY_BASE[strategy]}/history/${listDate}/`;
    const listed = await r2l.list({ prefix, limit: 1000 });
    const keys = (listed.objects || [])
      .map(o => o.key.slice(prefix.length).replace('.json', ''))
      .filter(k => /^\d{4}$/.test(k))
      .sort();
    return new Response(JSON.stringify({ ok: true, strategy, date: listDate, keys }), { status: 200, headers: BASE });
  }

  let key = (url.searchParams.get('key') || '').trim().replace(/^stock\//, '');
  if (!allowedKey(key)) {
    return new Response(JSON.stringify({ ok: false, error: 'key not allowed' }), { status: 403, headers: BASE });
  }

  const r2 = env && env.STOCK_R2;
  if (!r2 || typeof r2.get !== 'function') {
    return new Response(JSON.stringify({ ok: false, error: 'STOCK_R2 missing' }), { status: 500, headers: BASE });
  }

  const obj = await r2.get('stock/' + key);
  if (!obj) {
    return new Response(JSON.stringify({ ok: false, error: 'not found' }), { status: 404, headers: BASE });
  }
  const text = request.method === 'HEAD' ? null : await obj.text();
  return new Response(text, {
    status: 200,
    headers: { ...BASE, 'X-Stock-Key': 'stock/' + key },
  });
}
