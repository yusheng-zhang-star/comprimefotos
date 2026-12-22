// Cloudflare Pages Function —— /stock/fresh
// 某交易日各候选首次/最后出现的时点与次数。
// 默认读取苹顶归档；?strategy=xpg30 读取独立的 30 分钟策略归档。
// 数据来自 stock[/xpg30]/history/<date>/<HHMM>.json，边缘缓存 120 秒。

const BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'public, max-age=120',
};
const STRATEGIES = new Set(['pingding', 'xpg30', 'xpg30plus']);
const HISTORY_BASE = {
  pingding: 'stock',
  xpg30: 'stock/xpg30',
  xpg30plus: 'stock/xpg30plus',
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
  const strategy = (url.searchParams.get('strategy') || 'pingding').trim();
  if (!STRATEGIES.has(strategy)) return json({ ok: false, error: 'unknown strategy' }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ ok: false, error: 'bad date' }, 400);

  const r2 = ctx.env && ctx.env.STOCK_R2;
  if (!r2 || typeof r2.list !== 'function') return json({ ok: false, error: 'STOCK_R2 missing' }, 500);

  const ck = new Request(`https://comprimefotos.com/__fresh/${strategy}/${date}`, { method: 'GET' });
  const cache = caches.default;
  const hit = await cache.match(ck).catch(() => null);
  if (hit) return new Response(hit.body, { status: 200, headers: BASE });

  try {
    const prefix = `${HISTORY_BASE[strategy]}/history/${date}/`;
    const listed = await r2.list({ prefix, limit: 1000 });
    const keys = (listed.objects || [])
      .map((o) => o.key.slice(prefix.length).replace('.json', ''))
      .filter((k) => /^\d{4}$/.test(k))
      .sort();
    const points = keys.map(hhmm);

    const codes = {};
    for (const k of keys) {
      const obj = await r2.get(`${prefix}${k}.json`);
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

    const body = { ok: true, strategy, date, points, codes, n: Object.keys(codes).length };
    const res = json(body);
    ctx.waitUntil(cache.put(ck, new Response(JSON.stringify(body), { headers: BASE })).catch(() => {}));
    return res;
  } catch (e) {
    return json({ ok: false, error: String(e).slice(0, 120) }, 500);
  }
}
