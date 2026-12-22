// Cloudflare Pages Function —— /stock/candidates.json
// 最新候选读取入口。
//   默认 /stock/candidates.json                         → 苹顶突破（原数据键不变）
//   /stock/candidates.json?strategy=xpg30               → 30分钟放量大阳（独立键）
//   /stock/candidates.json?strategy=xpg30plus           → 30分钟共振（独立键）
//   /stock/candidates.json?strategy=fundbuy             → 资金验证 + WES 买点（独立键）
// 各策略互不回退、互不覆盖；苹顶在 R2/KV 都没有数据时仍回落静态文件。

const DEFAULT_KEY = 'stock:candidates';
const STRATEGIES = {
  pingding: { r2: 'stock/candidates.json', kv: true, staticFallback: true },
  xpg30: { r2: 'stock/xpg30/candidates.json', kv: false, staticFallback: false },
  xpg30plus: { r2: 'stock/xpg30plus/candidates.json', kv: false, staticFallback: false },
  fundbuy: { r2: 'stock/fundbuy/candidates.json', kv: false, staticFallback: false },
};

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
};

function minutesSince(ts) {
  // ts 形如 "2026-12-21 09:53"，北京时间；兼容带秒的新扫描器。
  const t = Date.parse(String(ts).replace(' ', 'T') + '+08:00');
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 60000));
}

function dataHeaders(doc, source, strategy, extra) {
  const headers = { ...BASE_HEADERS, 'X-Stock-Source': source, 'X-Stock-Strategy': strategy };
  const age = minutesSince(doc && doc.ts);
  if (age !== null) {
    headers['X-Stock-Age-Min'] = String(age);
    headers['X-Stock-Scan'] = String(doc.scan || '');
  }
  return { ...headers, ...(extra || {}) };
}

async function readObject(env, strategy) {
  const cfg = STRATEGIES[strategy];
  const r2 = env && env.STOCK_R2;
  if (r2 && typeof r2.get === 'function') {
    try {
      const obj = await r2.get(cfg.r2);
      if (obj) return { raw: await obj.text(), source: 'r2' };
    } catch (e) {
      console.error('[stock/candidates] R2 get failed:', strategy, e && e.message);
    }
  }
  // KV 只属于原苹顶链路；xpg30 不读取也不回退到苹顶数据。
  const kv = cfg.kv && env && env.STOCK_KV;
  if (kv && typeof kv.get === 'function') {
    try {
      const key = (env.STOCK_KV_KEY || DEFAULT_KEY).trim() || DEFAULT_KEY;
      const raw = await kv.get(key);
      if (raw) return { raw, source: 'kv' };
    } catch (e) {
      console.error('[stock/candidates] KV get failed:', e && e.message);
    }
  }
  return null;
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

  const url = new URL(request.url);
  const strategy = (url.searchParams.get('strategy') || 'pingding').trim();
  if (!STRATEGIES[strategy]) {
    return new Response(JSON.stringify({ ok: false, error: 'unknown strategy' }), {
      status: 400, headers: BASE_HEADERS,
    });
  }
  const cfg = STRATEGIES[strategy];
  const hit = await readObject(env, strategy);
  if (!hit) {
    if (cfg.staticFallback) return next();
    return new Response(JSON.stringify({ ok: false, strategy, error: 'not found', items: [] }), {
      status: 404, headers: dataHeaders({}, 'none', strategy),
    });
  }

  let doc;
  try {
    doc = JSON.parse(hit.raw);
  } catch (e) {
    console.error('[stock/candidates] 数据不是合法 JSON:', strategy);
    if (cfg.staticFallback) return next();
    return new Response(JSON.stringify({ ok: false, error: 'invalid json' }), {
      status: 502, headers: BASE_HEADERS,
    });
  }

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: dataHeaders(doc, hit.source, strategy) });
  }
  return new Response(JSON.stringify(doc), {
    status: 200,
    headers: dataHeaders(doc, hit.source, strategy),
  });
}
