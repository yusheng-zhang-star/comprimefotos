// Cloudflare Pages Function —— /stock/money
// 资金证据：代理东财公开的多股资金流快照（ulist，一次可带多只），返回主力净流入等。
//
//   GET /stock/money?codes=000032,600191   → JSON
//
// 返回：{ ok, ts, items: { "000032": { net, ratio, xl, lg }, ... }, missing:[], src }
//   net   主力净流入（万元，= 超大单 + 大单）
//   ratio 主力净流入占成交额百分比（东财口径，盘中随成交变化）
//   xl    超大单净流入（万元）｜ lg 大单净流入（万元）
//
// 说明：按代码分批（每批 45 只）调 ulist，67 只候选约 2 个上游请求；
//       上游失败返回 ok:false，面板隐藏资金列即可，不影响选股。

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0 Safari/537.36';
const UT = 'bd1d9ddb04089700cf9c27f6f7426281';
const FIELDS = 'f12,f14,f2,f3,f62,f184,f66,f69,f72,f75';
const BATCH = 10;
const RETRY = 2;

const BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: BASE });
}

// 6 位代码 → 东财 secid：0.=深市(0/3 开头) 1.=沪市(6 开头)
function secid(code) {
  return (code[0] === '6' ? '1.' : '0.') + code;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function wan(v) {
  const n = num(v);
  return n == null ? null : Math.round(n / 1e4);
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function oneBatch(codes) {
  const url = `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&ut=${UT}`
    + `&fields=${FIELDS}&secids=${codes.map(secid).join(',')}`;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 6000);
  try {
    const r = await fetch(url, {
      signal: ac.signal,
      headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/', Accept: '*/*' },
      cf: { cacheTtl: 0, cacheEverything: false },
    });
    if (!r.ok) throw new Error(`http ${r.status}`);
    const j = await r.json();
    const diff = j && j.data && j.data.diff;
    if (!diff) return {};
    const list = Array.isArray(diff) ? diff : Object.values(diff);
    const out = {};
    for (const it of list) {
      const code = String(it.f12 || '');
      if (!/^\d{6}$/.test(code)) continue;
      out[code] = { net: wan(it.f62), ratio: num(it.f184), xl: wan(it.f66), lg: wan(it.f72) };
    }
    return out;
  } finally {
    clearTimeout(t);
  }
}

export async function onRequest(context) {
  try {
    return await handle(context);
  } catch (e) {
    return json({ ok: false, err: 'handler: ' + String(e && e.message || e) }, 500);
  }
}

async function handle(context) {
  const { request } = context;
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...BASE, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' } });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { ...BASE, Allow: 'GET, HEAD, OPTIONS' } });
  }

  const url = new URL(request.url);
  const codes = (url.searchParams.get('codes') || '')
    .split(',').map(s => s.trim()).filter(s => /^\d{6}$/.test(s)).slice(0, 120);

  if (url.searchParams.get('probe') === '1') {   // 临时探针：直接看上游给什么
    const t0 = Date.now();
    try {
      const ac = new AbortController();
      const tm = setTimeout(() => ac.abort(), 5000);
      const r = await fetch('https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&ut=' + UT
        + '&fields=f12,f62&secids=0.002230', {
        signal: ac.signal, headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
      });
      clearTimeout(tm);
      const txt = await r.text();
      return json({ ok: true, probe: { status: r.status, ms: Date.now() - t0, snippet: txt.slice(0, 200) } });
    } catch (e) {
      return json({ ok: false, probe: { ms: Date.now() - t0, err: String(e && e.message || e) } });
    }
  }

  if (!codes.length) return json({ ok: true, ts: Date.now(), items: {}, missing: [], note: 'no codes' });

  // 45 秒缓存：同一批代码在窗口内复用（面板每轮刷新都会打一次）
  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}/stock/money?__k=${codes.join(',')}`, { method: 'GET' });
  if (url.searchParams.get('fresh') !== '1') {
    const hit = await cache.match(cacheKey);
    if (hit) return new Response(hit.body, { headers: BASE });
  }

  const chunks = [];
  for (let i = 0; i < codes.length; i += BATCH) chunks.push(codes.slice(i, i + BATCH));
  const items = {};
  let okBatch = 0;
  const errs = [];
  for (const chunk of chunks) {                 // 串行 + 重试：东财对短时并发很敏感
    let got = null;
    for (let attempt = 0; attempt < RETRY && !got; attempt++) {
      try {
        got = await oneBatch(chunk);
      } catch (e) {
        errs.push(String(e && e.message || e));
        if (attempt + 1 < RETRY) await sleep(350);
      }
    }
    if (!got) continue;
    okBatch += 1;
    Object.assign(items, got);
  }

  const missing = codes.filter(c => !items[c]);
  if (okBatch === 0) {
    return json({ ok: false, err: 'upstream unavailable', items: {}, missing, src: 'eastmoney' }, 502);
  }

  const body = JSON.stringify({
    ok: true, ts: Date.now(), items, missing, batches: `${okBatch}/${chunks.length}`,
    err: errs.length ? errs.slice(0, 2) : undefined, src: 'eastmoney',
  });
  const res = new Response(body, {
    headers: { ...BASE, 'Cache-Control': 'public, max-age=45' },
  });
  try {
    await cache.put(cacheKey, new Response(body, {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=45' },
    }));
  } catch (e) { /* 缓存失败不影响返回 */ }
  return new Response(body, { headers: BASE });
}
