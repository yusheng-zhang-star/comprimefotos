// Cloudflare Pages Function —— /stock/data
// 归档/资金面数据的只读出口：GET /stock/data?key=flow/2026-12-21.json
// 白名单与 publish.js 一致，只读、no-store；不存在的键直接 404。

const KEY_RE = /^(candidates\.json|history\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/[0-9]{4}\.json|flow\/[0-9]{4}-[0-9]{2}-[0-9]{2}\.json|pool\/latest\.json)$/; 

const BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
};

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...BASE, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' } });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { ...BASE, Allow: 'GET, HEAD, OPTIONS' } });
  }

  const url = new URL(request.url);
  let key = (url.searchParams.get('key') || '').trim().replace(/^stock\//, '');
  if (!KEY_RE.test(key)) {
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
