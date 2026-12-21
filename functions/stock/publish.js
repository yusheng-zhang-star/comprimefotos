// Cloudflare Pages Function —— /stock/publish
// 云端选股脚本把当日待选区 JSON 直接 PUT 到这里，由本函数写入 R2（STOCK_R2 绑定）。
// 取代原来「本机写 JSON + wrangler 部署」。
//
// 鉴权：请求头 x-write-token 必须等于 Pages 环境变量 STOCK_PUBLISH_TOKEN（secret_text）。
// 校验：必须是合法 JSON，且含 ts / items（字段与静态 candidates.json 完全一致）。
// 限流：单次 body 上限 2MB；写入对象键固定 stock/candidates.json（不能被请求方指定）。

const R2_KEY = 'stock/candidates.json';
const MAX_BYTES = 2_000_000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'x-write-token, content-type',
};

function json(status, obj, extra) {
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
    return json(405, { ok: false, error: 'method not allowed' }, { Allow: 'POST, PUT, OPTIONS' });
  }

  const expect = env && env.STOCK_PUBLISH_TOKEN;
  if (!expect) {
    return json(500, { ok: false, error: 'publish disabled: STOCK_PUBLISH_TOKEN not configured' });
  }
  const got = request.headers.get('x-write-token') || '';
  if (got !== expect) {
    return json(403, { ok: false, error: 'bad token' });
  }

  const r2 = env && env.STOCK_R2;
  if (!r2 || typeof r2.put !== 'function') {
    return json(500, { ok: false, error: 'R2 binding STOCK_R2 missing' });
  }

  const body = await request.text();
  if (!body) return json(400, { ok: false, error: 'empty body' });
  if (body.length > MAX_BYTES) return json(413, { ok: false, error: 'payload too large' });

  let doc;
  try {
    doc = JSON.parse(body);
  } catch (e) {
    return json(400, { ok: false, error: 'invalid json: ' + e.message });
  }
  if (!doc || typeof doc.ts !== 'string' || !Array.isArray(doc.items)) {
    return json(400, { ok: false, error: 'payload shape: need ts(string) + items(array)' });
  }

  try {
    await r2.put(R2_KEY, body, {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata: { ts: String(doc.ts).slice(0, 32), scan: String(doc.scan || '').slice(0, 8) },
    });
  } catch (e) {
    return json(502, { ok: false, error: 'r2 put failed: ' + (e && e.message) });
  }

  return json(200, {
    ok: true,
    key: R2_KEY,
    bytes: body.length,
    ts: doc.ts,
    count: doc.count,
  });
}
