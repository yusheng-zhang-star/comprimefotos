// Cloudflare Pages Function —— /stock/candidates.json
// 盘中待选区：从 KV 读扫描脚本写入的最新一版，application/json + 强 no-store。
//
// 约定：
//   KV 绑定名     STOCK_KV            （Pages 项目 Settings → Functions → KV 绑定）
//   KV 键名       stock:candidates     （可用环境变量 STOCK_KV_KEY 覆盖）
//   KV 里的值     与原来静态 candidates.json 完全同一份 JSON：
//                 { ts, label, date, scan, count, items[{code,name,level,ind,price,edge,top,retr,lvl,isNew}] }
//
// 没绑 KV / KV 里没值 / 值不是合法 JSON 时，自动 next() 回落到静态文件，
// 保证上线当天即使云端还没写过一版，面板也不会白屏。

const DEFAULT_KEY = 'stock:candidates';

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
};

function minutesSince(ts) {
  // ts 形如 "2026-12-21 09:53"，北京时间
  const t = Date.parse(String(ts).replace(' ', 'T') + '+08:00');
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 60000));
}

export async function onRequest(context) {
  const { request, env, next } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: BASE_HEADERS });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: { ...BASE_HEADERS, Allow: 'GET, HEAD, OPTIONS' },
    });
  }

  const kv = env && env.STOCK_KV;
  if (!kv || typeof kv.get !== 'function') {
    return next();                       // 未绑定 KV：回落静态文件
  }

  const key = (env.STOCK_KV_KEY || DEFAULT_KEY).trim() || DEFAULT_KEY;

  let raw = null;
  try {
    raw = await kv.get(key);
  } catch (e) {
    console.error('[stock/candidates] KV get failed:', e && e.message);
    return next();
  }
  if (!raw) return next();

  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (e) {
    console.error('[stock/candidates] KV 值不是合法 JSON，回落静态');
    return next();
  }

  const headers = { ...BASE_HEADERS, 'X-Stock-Source': 'kv' };
  const age = minutesSince(doc && doc.ts);
  if (age !== null) {
    headers['X-Stock-Age-Min'] = String(age);
    headers['X-Stock-Scan'] = String(doc.scan || '');
  }

  const payload = JSON.stringify(doc);
  if (request.method === 'HEAD') {
    headers['Content-Length'] = String(new TextEncoder().encode(payload).length);
    return new Response(null, { status: 200, headers });
  }
  return new Response(payload, { status: 200, headers });
}
