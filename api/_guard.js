// ============================================================================
// AI LEARNING PORTAL - api/_guard.js  (shared by api/chat.js and api/grade-frq.js)
// Protects the Claude API credit. Files starting with "_" are not public endpoints.
//
//   1. Same-site check: requests must come from this website's own pages
//      (or from an address listed in the ALLOWED_ORIGINS environment variable).
//   2. Per-visitor rate limits: per minute and per hour.
//   3. A daily cap on all requests together.
//
// Counts are kept in memory by default (per server instance). For one shared,
// stronger count across every instance, add a free Upstash Redis database in
// Vercel and set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.
// Optional tuning: DAILY_LIMIT (default 1500 requests a day).
// ============================================================================
const LIMITS = {
    chat: [{ name: 'minute', ms: 60_000, max: 12 }, { name: 'hour', ms: 3_600_000, max: 120 }],
    grade: [{ name: 'minute', ms: 60_000, max: 10 }, { name: 'hour', ms: 3_600_000, max: 60 }]
};
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT) || 1500;

// ---- Who is asking -----------------------------------------------------------
export function clientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    const first = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim();
    return first || req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
}

// Browsers attach an Origin header to fetch POSTs. Only our own pages (or listed sites) may call the AI.
function sameSite(req) {
    const src = req.headers.origin || req.headers.referer || '';
    if (!src) return false;
    let host;
    try { host = new URL(src).host; } catch { return false; }
    const ownHost = req.headers['x-forwarded-host'] || req.headers.host || '';
    if (host === ownHost) return true;
    const extra = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    return extra.some(e => { try { return new URL(e).host === host; } catch { return e === host; } });
}

// ---- Counting ----------------------------------------------------------------
const memory = new Map();   // key -> { count, resetAt }
function memoryCount(key, ttlMs) {
    const now = Date.now();
    let e = memory.get(key);
    if (!e || e.resetAt <= now) { e = { count: 0, resetAt: now + ttlMs }; memory.set(key, e); }
    e.count++;
    if (memory.size > 5000) for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);   // tidy old entries
    return e.count;
}
async function redisCount(key, ttlSec) {
    const url = process.env.UPSTASH_REDIS_REST_URL, token = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) return null;
    try {
        const res = await fetch(`${url.replace(/\/$/, '')}/pipeline`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify([['INCR', key], ['EXPIRE', key, String(ttlSec), 'NX']])
        });
        if (!res.ok) return null;
        const out = await res.json();
        const n = Number(out?.[0]?.result);
        return Number.isFinite(n) ? n : null;
    } catch { return null; }      // if Redis is unreachable, fall back to memory counting
}
async function count(key, ttlMs) {
    const shared = await redisCount(key, Math.ceil(ttlMs / 1000) + 5);
    return shared ?? memoryCount(key, ttlMs);
}

// ---- The check ---------------------------------------------------------------
// Returns true when the request may continue; otherwise it has already replied.
export async function guard(req, res, kind = 'chat', { requireSameSite = true } = {}) {
    if (requireSameSite && !sameSite(req)) {
        res.status(403).json({ error: 'This AI endpoint only works from the AI Learning Portal website.', reason: 'forbidden_origin' });
        return false;
    }
    const ip = clientIp(req), now = Date.now();
    for (const w of LIMITS[kind] || LIMITS.chat) {
        const bucket = Math.floor(now / w.ms);
        const n = await count(`rl:${kind}:${w.name}:${ip}:${bucket}`, w.ms);
        if (n > w.max) {
            const retry = Math.ceil(((bucket + 1) * w.ms - now) / 1000);
            res.setHeader('Retry-After', String(retry));
            res.status(429).json({ error: `Too many requests. Try again in ${retry > 90 ? Math.ceil(retry / 60) + ' minutes' : retry + ' seconds'}.`, reason: 'rate_limited', retryAfter: retry });
            return false;
        }
    }
    const day = new Date(now).toISOString().slice(0, 10);
    if (await count(`rl:day:${day}`, 86_400_000) > DAILY_LIMIT) {
        res.status(429).json({ error: 'The AI has reached its daily limit. It will be back tomorrow.', reason: 'daily_limit' });
        return false;
    }
    return true;
}
