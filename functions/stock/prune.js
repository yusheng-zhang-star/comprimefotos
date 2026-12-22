// Cloudflare Pages Function —— /stock/prune
// R2 归档滚动清理：把 stock/ 下的对象总量压到 MAX_BYTES 以内，从最旧的删起。
//
// 鉴权：请求头 x-write-token = Pages 环境变量 STOCK_PUBLISH_TOKEN
// 触发：POST /stock/prune（GET 只返回当前用量，不删任何东西，方便看账）
// 上限：环境变量 R2_MAX_BYTES，默认 200MB；R2_MIN_KEEP 默认 30（最近 30 个文件永不删）
//
// 保护对象：苹顶/xpg30/xpg30plus 最新结果、stock/flow/<今天>.json、stock/pool/latest.json
// 排序依据：键名的字典序即时间序（history 是 YYYY-MM-DD/HHMM，flow 是 YYYY-MM-DD）。

const PREFIXES = ['stock/history/', 'stock/xpg30/history/', 'stock/xpg30plus/history/', 'stock/flow/', 'stock/pool/'];
const PROTECT = ['stock/candidates.json', 'stock/xpg30/candidates.json', 'stock/xpg30plus/candidates.json'];
const DEFAULT_MAX = 200 * 1024 * 1024;
const DEFAULT_MIN_KEEP = 30;

const HDRS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'x-write-token, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const out = (status, obj) => new Response(JSON.stringify(obj), { status, headers: HDRS });

// 键名 → 可比较的时间串：history 到分钟，flow 记当天收盘，pool 视为最新
function sortKey(k) {
  let m = /^stock\/(?:(?:xpg30|xpg30plus)\/)?history\/(\d{4}-\d{2}-\d{2})\/(\d{4})\.json$/.exec(k);
  if (m) return m[1] + m[2];
  m = /^stock\/flow\/(\d{4}-\d{2}-\d{2})\.json$/.exec(k);
  if (m) return m[1] + '2359';
  if (/^stock\/pool\/latest\.json$/.test(k)) return '99999999';
  return '00000000';
}

async function listAll(r2, prefix) {
  const acc = [];
  let cursor = undefined;
  for (let i = 0; i < 20; i++) {                      // 最多 20 页 × 500 = 1 万对象，够用
    const res = await r2.list({ prefix, cursor, limit: 500 });
    for (const o of res.objects || []) {
      acc.push({ key: o.key, size: (o.size || 0), uploaded: o.uploaded ? +new Date(o.uploaded) : 0 });
    }
    if (!res.truncated || !res.cursor) break;
    cursor = res.cursor;
  }
  return acc;
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HDRS });

  const r2 = env && env.STOCK_R2;
  if (!r2 || typeof r2.list !== 'function') return out(500, { ok: false, error: 'R2 binding STOCK_R2 missing' });

  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);  // 北京时间
  const protect = new Set(PROTECT.concat([`stock/flow/${today}.json`]));

  // 汇总用量
  let files = [];
  for (const p of PREFIXES) files = files.concat(await listAll(r2, p));
  files.sort((a, b) => (sortKey(a.key) < sortKey(b.key) ? -1 : sortKey(a.key) > sortKey(b.key) ? 1 : 0));   // 旧 → 新
  const totalBefore = files.reduce((s, f) => s + f.size, 0);
  const url = new URL(request.url);
  const maxBytes = +(url.searchParams.get('max') || env.R2_MAX_BYTES || DEFAULT_MAX);
  const minKeep = +(url.searchParams.get('keep') || env.R2_MIN_KEEP || DEFAULT_MIN_KEEP);

  const usage = {
    ok: true,
    totalBefore,
    maxBytes,
    files: files.length,
    headroom: Math.max(0, maxBytes - totalBefore),
  };

  if (request.method === 'GET' || url.searchParams.get('report') === '1') {
    return out(200, { ...usage, mode: 'report', note: 'POST 同地址执行清理' });
  }
  if (request.method !== 'POST') return out(405, { ok: false, error: 'method not allowed' });

  const expect = env && env.STOCK_PUBLISH_TOKEN;
  if (!expect) return out(500, { ok: false, error: 'prune disabled: STOCK_PUBLISH_TOKEN not configured' });
  if ((request.headers.get('x-write-token') || '') !== expect) return out(403, { ok: false, error: 'bad token' });

  let running = totalBefore;
  const deleted = [];
  // 从最旧开始删，但永远保留最后 minKeep 个 + 保护键
  const ceiling = Math.max(0, files.length - minKeep);
  for (let i = 0; i < ceiling && running > maxBytes; i++) {
    const f = files[i];
    if (protect.has(f.key)) continue;
    try {
      await r2.delete(f.key);
      running -= f.size;
      deleted.push({ key: f.key, size: f.size });
    } catch (e) { /* 单个失败跳过，继续下一个 */ }
  }

  return out(200, {
    ok: true,
    mode: 'prune',
    totalBefore,
    totalAfter: Math.max(0, running),
    maxBytes,
    minKeep,
    deletedCount: deleted.length,
    deleted: deleted.slice(0, 30),
    files: files.length,
  });
}
