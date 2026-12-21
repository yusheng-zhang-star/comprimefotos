// Cloudflare Pages Function —— /stock/fresh
// 信号新鲜度：统计某交易日各只候选「首次出现在哪个时点、今天出现几次」。
//
//   GET /stock/fresh?date=2026-12-21   → JSON
//
// 返回：{ ok, date, points:["1252","1429","1454"], codes:{ "002230": {first:"12:52", cnt:3, last:"14:54"} } }
// 数据来自当日归档 stock/history/<date>/<HHMM>.json，一次读全、边缘缓存 120 秒。

const BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'public, max-age=120',
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: BASE });
}

function hhmm(k) {
  return k.slice(0, 2) + ':' + k.slice(2, 4);
}

export async function onRequestGet(ctx) {
  const url = new URL(ctx.request.url);
  const date = (url.searchParams.get('date') || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ ok: false, error: 'bad date' }, 400);

  const r2 = ctx.env && ctx.env.STOCK_R2;
  if (!r2 || typeof r2.list !== 'function') return json({ ok: false, error: 'STOCK_R2 missing' }, 500);

  const ck = new Request('https://comprimefotos.com/__fresh/' + date, { method: 'GET' });
  const cache = caches.default;
  const hit = await cache.match(ck).catch(() => null);
  if (hit) return new Response(hit.body, { status: 200, headers: BASE });

  try {
    const prefix = `stock/history/${date}/`;
    const listed = await r2.list({ prefix, limit: 1000 });
    const keys = (listed.objects || [])
      .map((o) => o.key.slice(prefix.length).replace('.json', ''))
      .filter((k) => /^\d{4}$/.test(k))
      .sort();
    const points = keys.map(hhmm);

    const codes = {};
    for (const k of keys) {
      const obj = await r2.get(`stock/history/${date}/${k}.json`);
      if (!obj) continue;
      let doc = null;
      try {
        doc = await obj.json();
      } catch (e) {
        continue;
      }
      const items = (doc && doc.items) || [];
      for (const it of items) {
        const c = String(it.code || '').padStart(6, '0');
        if (!/^\d{6}$/.test(c)) continue;
        const t = hhmm(k);
        const rec = codes[c];
        if (!rec) codes[c] = { first: t, cnt: 1, last: t };
        else {
          rec.cnt += 1;
          rec.last = t;
          if (t < rec.first) rec.first = t;
        }
      }
    }

    const body = { ok: true, date, points, codes, n: Object.keys(codes).length };
    const res = json(body);
    ctx.waitUntil(cache.put(ck, new Response(JSON.stringify(body), { headers: BASE })).catch(() => {}));
    return res;
  } catch (e) {
    return json({ ok: false, error: String(e).slice(0, 120) }, 500);
  }
}
