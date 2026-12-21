// Cloudflare Pages Function —— /stock/candidates.json
// 盘中待选区：从 R2 / KV 读扫描脚本写入的最新一版，application/json + 强 no-store。
//
// 读取优先级：
//   1. R2 绑定 STOCK_R2（默认方案，对象键 stock/candidates.json）
//   2. KV 绑定 STOCK_KV（可选，键 stock:candidates）
//   3. 都没有 / 读不到 / 不是合法 JSON → next() 回落静态文件，保证面板不白屏。
//
// 写入见同目录 publish.js（POST/PUT /stock/publish，凭环境变量 STOCK_PUBLISH_TOKEN）。
//
// 数据与原静态 candidates.json 完全同一份 JSON：
//   { ts, label, date, scan, count, items[{code,name,level,ind,price,edge,top,retr,lvl,isNew}] }

const DEFAULT_KEY = 'stock:candidates';
const R2_KEY = 'stock/candidates.json';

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

function dataHeaders(doc, source, extra) {
  const headers = { ...BASE_HEADERS, 'X-Stock-Source': source };
  const age = minutesSince(doc && doc.ts);
  if (age !== null) {
    headers['X-Stock-Age-Min'] = String(age);
    headers['X-Stock-Scan'] = String(doc.scan || '');
  }
  return { ...headers, ...(extra || {}) };
}

async function readObject(env) {
  // 1) R2
  const r2 = env && env.STOCK_R2;
  if (r2 && typeof r2.get === 'function') {
    try {
      const obj = await r2.get(R2_KEY);
      if (obj) return { raw: await obj.text(), source: 'r2' };
    } catch (e) {
      console.error('[stock/candidates] R2 get failed:', e && e.message);
    }
  }
  // 2) KV（可选，需要带 Workers KV Storage:Edit 权限的 token 才能建）
  const kv = env && env.STOCK_KV;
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

  const hit = await readObject(env);
  if (!hit) return next();                 // 未绑定 / 没数据：回落静态文件

  let doc;
  try {
    doc = JSON.parse(hit.raw);
  } catch (e) {
    console.error('[stock/candidates] 数据不是合法 JSON，回落静态');
    return next();
  }

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: dataHeaders(doc, hit.source) });
  }
  return new Response(JSON.stringify(doc), {
    status: 200,
    headers: dataHeaders(doc, hit.source),
  });
}
