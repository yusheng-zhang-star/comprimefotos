// Cloudflare Pages Function —— /stock/publish
// 云端选股脚本把数据 PUT 到这里，由本函数写入 R2（STOCK_R2 绑定）。
// 鉴权：请求头 x-write-token 必须等于 Pages 环境变量 STOCK_PUBLISH_TOKEN。
// 白名单同时容纳苹顶、xpg30、xpg30plus 和 fundbuy，但各策略最新结果、归档路径完全隔离。

const DEFAULT_KEY = 'stock/candidates.json';
const XPG30_KEY = 'stock/xpg30/candidates.json';
const XPG30PLUS_KEY = 'stock/xpg30plus/candidates.json';
const FUNDBUY_KEY = 'stock/fundbuy/candidates.json';
const KEY_RE = /^stock\/(?:candidates\.json|history\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/[0-9]{4}\.json|flow\/[0-9]{4}-[0-9]{2}-[0-9]{2}\.json|pool\/latest\.json|(?:xpg30|xpg30plus|fundbuy)\/candidates\.json|(?:xpg30|xpg30plus|fundbuy)\/history\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/[0-9]{4}\.json)$/;
const LATEST_KEYS = new Set([DEFAULT_KEY, XPG30_KEY, XPG30PLUS_KEY, FUNDBUY_KEY]);
const XPG_STRATEGY_BY_KEY = {
  [XPG30_KEY]: 'xpg30',
  [XPG30PLUS_KEY]: 'xpg30plus',
  [FUNDBUY_KEY]: 'fundbuy',
};
const MAX_BYTES = 2_000_000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'x-write-token, x-stock-key, content-type',
};

function jsonResp(status, obj, extra) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...(extra || {}) },
  });
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }
  if (request.method !== 'POST' && request.method !== 'PUT') {
    return jsonResp(405, { ok: false, error: 'method not allowed' }, { Allow: 'POST, PUT, OPTIONS' });
  }

  const expect = env && env.STOCK_PUBLISH_TOKEN;
  if (!expect) {
    return jsonResp(500, { ok: false, error: 'publish disabled: STOCK_PUBLISH_TOKEN not configured' });
  }
  if ((request.headers.get('x-write-token') || '') !== expect) {
    return jsonResp(403, { ok: false, error: 'bad token' });
  }

  const r2 = env && env.STOCK_R2;
  if (!r2 || typeof r2.put !== 'function') {
    return jsonResp(500, { ok: false, error: 'R2 binding STOCK_R2 missing' });
  }

  const url = new URL(request.url);
  const key = (url.searchParams.get('key') || request.headers.get('x-stock-key') || DEFAULT_KEY).trim();
  if (!KEY_RE.test(key)) {
    return jsonResp(403, { ok: false, error: 'key not allowed: ' + key.slice(0, 80) });
  }

  const body = await request.text();
  if (!body) return jsonResp(400, { ok: false, error: 'empty body' });
  if (body.length > MAX_BYTES) return jsonResp(413, { ok: false, error: 'payload too large' });

  let doc;
  try {
    doc = JSON.parse(body);
  } catch (e) {
    return jsonResp(400, { ok: false, error: 'invalid json: ' + e.message });
  }
  if (!doc || typeof doc !== 'object') return jsonResp(400, { ok: false, error: 'payload must be object' });
  if (LATEST_KEYS.has(key) && (typeof doc.ts !== 'string' || !Array.isArray(doc.items))) {
    return jsonResp(400, { ok: false, error: 'candidates payload needs ts(string) + items(array)' });
  }
  const expectedStrategy = XPG_STRATEGY_BY_KEY[key];
  if (expectedStrategy && doc.strategy !== expectedStrategy) {
    return jsonResp(400, { ok: false, error: `${expectedStrategy} payload requires strategy=${expectedStrategy}` });
  }

  try {
    await r2.put(key, body, {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata: { ts: String(doc.ts || doc.updated || '').slice(0, 32),
                        scan: String(doc.scan || '').slice(0, 8) },
    });
  } catch (e) {
    return jsonResp(502, { ok: false, error: 'r2 put failed: ' + (e && e.message) });
  }

  return jsonResp(200, { ok: true, key, bytes: body.length, ts: doc.ts || null, count: doc.count || null });
}
