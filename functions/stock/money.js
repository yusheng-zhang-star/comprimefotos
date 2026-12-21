// Cloudflare Pages Function —— /stock/money
// 资金证据：代理东财公开的资金流排行（全市场主力净流入），按面板给的股票代码过滤后返回。
//
//   GET /stock/money?codes=000032,600191   → JSON（整市场快照缓存 45 秒，再按 codes 过滤）
//   GET /stock/money?...&fresh=1           → 绕过缓存
//
// 返回：{ ok, ts, items: { "000032": { net, ratio, xl, lg }, ... }, missing:[], src }
//   net   主力净流入（万元，= 超大单 + 大单）
//   ratio 主力净流入占成交额百分比
//   xl    超大单净流入（万元）｜ lg 大单净流入（万元）
//
// 只读公开数据，不写任何东西。上游失败返回 ok:false，面板隐藏资金列即可，不影响选股。
// 说明：全市场约 5500 只，按 1000/页 抓 6 页，一次性拿到整市场，再按需过滤，
//       避免按个股逐个请求撞 Cloudflare 单次子请求上限。

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0 Safari/537.36';
const UT = 'bd1d9ddb04089700cf9c27f6f7426281';
const FS = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23';
const FIELDS = 'f12,f14,f2,f3,f62,f184,f66,f69,f72,f75';
const PAGE = 1000;
const PAGES = 6;

const BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: BASE });
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function wan(v) {                       // 元 → 万元，保留整数
  const n = num(v);
  return n == null ? null : Math.round(n / 1e4);
}

async function onePage(pn) {
  const url = `https://push2.eastmoney.com/api/qt/clist/get?pn=${pn}&pz=${PAGE}&po=1&np=1`
    + `&ut=${UT}&fltt=2&invt=2&fid=f62&fs=${encodeURIComponent(FS)}&fields=${FIELDS}`;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 8000);
  try {
    const r = await fetch(url, {
      signal: ac.signal,
      headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/', Accept: '*/*' },
      cf: { cacheTtl: 0, cacheEverything: false },
    });
    if (!r.ok) throw new Error(`http ${r.status}`);
    const j = await r.json();
    const diff = j && j.data && j.data.diff;
    if (!diff) return [];
    const list = Array.isArray(diff) ? diff : Object.values(diff);
    return list.map(it => ({
      code: String(it.f12 || ''),
      net: wan(it.f62),
      ratio: num(it.f184),
      xl: wan(it.f66),
      lg: wan(it.f72),
    })).filter(x => /^\d{6}$/.test(x.code));
  } finally {
    clearTimeout(t);
  }
}

async function marketMap() {
  const settled = await Promise.allSettled(
    Array.from({ length: PAGES }, (_, i) => onePage(i + 1)));
  const map = {};
  let okPages = 0;
  for (const s of settled) {
    if (s.status !== 'fulfilled') continue;
    okPages += 1;
    for (const row of s.value) map[row.code] = row;
  }
  return { map, okPages };
}

export async function onRequest(context) {
  const { request } = context;
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...BASE, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' } });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { ...BASE, Allow: 'GET, HEAD, OPTIONS' } });
  }

  const url = new URL(request.url);
  const codes = (url.searchParams.get('codes') || '')
    .split(',').map(s => s.trim()).filter(s => /^\d{6}$/.test(s)).slice(0, 80);
  const fresh = url.searchParams.get('fresh') === '1';

  // 整市场快照缓存 45 秒：同一个 45 秒窗口里所有面板请求共用一次抓取
  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}/stock/money?__market=1`, { method: 'GET' });
  let payload = null;
  if (!fresh) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      try { payload = await hit.json(); } catch (e) { payload = null; }
    }
  }
  if (!payload) {
    const { map, okPages } = await marketMap();
    if (okPages === 0) return json({ ok: false, err: 'upstream unavailable', items: {}, missing: codes, src: 'eastmoney' }, 502);
    payload = { ts: Date.now(), map, okPages, total: Object.keys(map).length };
    if (!fresh) {
      await cache.put(cacheKey, new Response(JSON.stringify(payload), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=45' },
      }));
    }
  }

  const items = {};
  const missing = [];
  for (const c of codes) {
    const row = payload.map[c];
    if (row) items[c] = { net: row.net, ratio: row.ratio, xl: row.xl, lg: row.lg };
    else missing.push(c);
  }
  return json({
    ok: true,
    ts: payload.ts,
    coverage: payload.total,
    pages: payload.okPages,
    items,
    missing,
    src: 'eastmoney',
  });
}
