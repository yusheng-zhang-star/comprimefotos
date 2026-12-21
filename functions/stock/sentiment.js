// Cloudflare Pages Function —— /stock/sentiment
// 市场情绪温度计 + 板块热度：代理东财公开的涨停池 / 炸板池 / 跌停池，聚合成一个小 JSON。
//
//   GET /stock/sentiment            → JSON（缓存 45 秒）
//   GET /stock/sentiment?fresh=1    → 绕过缓存
//
// 返回字段：
//   { ok, ts, date, zt, zb, dt, sealRate, maxStreak, streak{1:n,2:n,...},
//     inds[{name, zt}], src }
//
// 说明：只读公开行情快照，不写任何东西；上游失败时返回 ok:false，面板会自动隐藏温度计，
//       不影响选股与候选区。

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0 Safari/537.36';
const UT = '7eea3edcaed734bea9cbfc24409ed989';
const BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
};

function shanghaiDate(d) {
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  return t.toISOString().slice(0, 10).replace(/-/g, '');
}

function withTimeout(promise, ms) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  return promise(ac.signal).finally(() => clearTimeout(t));
}

async function pool(kind, date) {
  const path = kind === 'zt' ? 'getTopicZTPool'
    : kind === 'zb' ? 'getTopicZBPool'
    : 'getTopicDTPool';
  const url = `https://push2ex.eastmoney.com/${path}?ut=${UT}&dpt=wz.ztzt`
    + `&Pageindex=0&pagesize=800&sort=fbt%3Aasc&date=${date}`;
  const r = await withTimeout(signal => fetch(url, {
    signal,
    headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/ztb/', Accept: '*/*' },
    cf: { cacheTtl: 0, cacheEverything: false },
  }), 8000);
  if (!r.ok) throw new Error(`${kind} http ${r.status}`);
  const j = await r.json();
  const data = (j && j.data) || {};
  return { total: Number(data.tc || 0), list: Array.isArray(data.pool) ? data.pool : [] };
}

export async function onRequest(context) {
  const { request } = context;
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...BASE, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' } });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { ...BASE, Allow: 'GET, HEAD, OPTIONS' } });
  }

  const now = new Date();
  const date = shanghaiDate(now);
  const url = new URL(request.url);
  const fresh = url.searchParams.get('fresh') === '1';
  const cacheKey = new Request(`https://sentiment.internal/${date}`, { method: 'GET' });

  let cache = null;
  try { cache = caches.default; } catch (e) { cache = null; }
  if (cache && !fresh) {
    const hit = await cache.match(cacheKey);
    if (hit) return new Response(hit.body, { headers: BASE });
  }

  let out;
  try {
    const [zt, zb, dt] = await Promise.all([pool('zt', date), pool('zb', date), pool('dt', date)]);
    const streak = {};
    let maxStreak = 0;
    const indMap = {};
    for (const it of zt.list) {
      const n = Number(it.lbc || 1) || 1;
      streak[n] = (streak[n] || 0) + 1;
      if (n > maxStreak) maxStreak = n;
      const ind = String(it.hybk || '').trim();
      if (ind) indMap[ind] = (indMap[ind] || 0) + 1;
    }
    const inds = Object.keys(indMap)
      .map(k => ({ name: k, zt: indMap[k] }))
      .sort((a, b) => b.zt - a.zt)
      .slice(0, 12);
    const denom = zt.total + zb.total;
    out = {
      ok: true,
      ts: `${String(now.getUTCHours() + 8).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`,
      date,
      zt: zt.total,
      zb: zb.total,
      dt: dt.total,
      sealRate: denom ? Math.round((zt.total / denom) * 1000) / 10 : null,
      maxStreak,
      streak,
      inds,
      src: 'eastmoney',
    };
  } catch (e) {
    out = { ok: false, ts: '', date, error: String(e && e.message || e), src: 'eastmoney' };
  }

  const body = JSON.stringify(out);
  const resp = new Response(body, {
    status: out.ok ? 200 : 503,
    headers: { ...BASE, 'Cache-Control': BASE['Cache-Control'] },
  });
  if (cache && out.ok) {
    try {
      await cache.put(cacheKey, new Response(body, {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=45' },
      }));
    } catch (e) { /* ignore */ }
  }
  return resp;
}
