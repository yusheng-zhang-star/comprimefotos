// Cloudflare Pages Function —— /stock/quote
// 行情代理：服务端从腾讯 qt.gtimg.cn 拉实时快照，转成 JSON 给面板，
// 避免浏览器直连腾讯（批量 60+ 只时会被 405/限频打断，候选价格列出现「—」）。
//
//   GET /stock/quote?codes=sz002230,sh600000   → JSON
//
// 返回：{ ok, ts, src, items: { "sz002230": { name, price, prev, open, high, low,
//          pct, chg, time, turnover, volRatio, bids, asks, outer, inner } } }
// 30 秒边缘缓存，收盘后价格不再变化也不影响。

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0 Safari/537.36';
const SYM = /^(sh|sz|bj)\d{6}$/;
const MAXC = 90;
const CACHE_S = 30;

const BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
};

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { ...BASE, ...extra } });
}

function decodeGbk(buf) {
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch (e) {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch (e2) {
      return new TextDecoder('utf-8').decode(buf);
    }
  }
}

function num(v) {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

function parse(text) {
  const out = {};
  const re = /v_([a-z]{2}\d{6})="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) {
    const sym = m[1];
    const p = m[2].split('~');
    if (p.length < 50) continue;
    const price = num(p[3]);
    const prev = num(p[4]);
    if (!(price > 0) || !(prev > 0)) continue;
    const bids = [];
    const asks = [];
    for (let i = 0; i < 5; i++) {
      bids.push([num(p[9 + i * 2]), num(p[10 + i * 2])]);
      asks.push([num(p[19 + i * 2]), num(p[20 + i * 2])]);
    }
    out[sym] = {
      name: p[1] || sym.slice(2),
      price,
      prev,
      open: num(p[5]),
      time: p[30] || '',
      chg: num(p[31]) || Number((price - prev).toFixed(2)),
      pct: num(p[32]) || Number(((price / prev - 1) * 100).toFixed(2)),
      high: num(p[33]) || price,
      low: num(p[34]) || price,
      turnover: num(p[38]),
      volRatio: num(p[49]),
      bids,
      asks,
      outer: num(p[7]),
      inner: num(p[8]),
    };
  }
  return out;
}

export async function onRequestGet(ctx) {
  const url = new URL(ctx.request.url);
  const raw = (url.searchParams.get('codes') || '').split(',');
  const codes = [];
  for (const c of raw) {
    const s = c.trim().toLowerCase();
    if (SYM.test(s) && !codes.includes(s)) codes.push(s);
  }
  if (!codes.length) return json({ ok: false, error: 'no valid codes' }, 400);
  if (codes.length > MAXC) codes.length = MAXC;

  const cache = caches.default;
  const ck = new Request('https://comprimefotos.com/__qcache/' + codes.join(','), { method: 'GET' });
  const hit = await cache.match(ck).catch(() => null);
  if (hit) {
    const j = await hit.json().catch(() => null);
    if (j && j.ok) return json({ ...j, cached: true });
  }

  try {
    const upstream = 'https://qt.gtimg.cn/q=' + codes.join(',');
    const r = await fetch(upstream, {
      headers: { 'User-Agent': UA, Referer: 'https://finance.qq.com/' },
      cf: { cacheTtl: 0 },
    });
    if (!r.ok) return json({ ok: false, error: 'upstream ' + r.status }, 502);
    const text = decodeGbk(await r.arrayBuffer());
    const items = parse(text);
    const missing = codes.filter((c) => !items[c]);
    if (!Object.keys(items).length) return json({ ok: false, error: 'parse empty', missing }, 502);

    const body = { ok: true, ts: new Date().toISOString(), src: 'tencent-qt', items, missing };
    const res = json(body, 200, { 'Cache-Control': `public, max-age=${CACHE_S}` });
    if (missing.length < codes.length) {
      ctx.waitUntil(cache.put(ck, new Response(JSON.stringify(body), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `max-age=${CACHE_S}` },
      })).catch(() => {}));
    }
    return res;
  } catch (e) {
    return json({ ok: false, error: String(e).slice(0, 120) }, 502);
  }
}
