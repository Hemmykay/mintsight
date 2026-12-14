// Mintsight's data proxy (a Cloudflare Worker), for CoinGecko, Solana RPC and RugCheck.
//
// The extension calls this instead of those services when a user hasn't set up their
// own. Mintsight's keys live here as Worker secrets (CG_API_KEY, RPC_URL,
// RUGCHECK_API_KEY) and never reach the browser. The proxy:
//   - only forwards the few read-only calls Mintsight uses,
//   - caches each answer for a short time, so one CoinGecko call serves everyone
//     looking at the same token,
//   - limits each install, so one user can't use up the shared allowance,
//   - stays under the plan's per-minute limit instead of working around it.
//
// Requests (header x-mintsight-install: a random id the extension makes once per install):
//   GET  /v1/<CoinGecko path>?<params>     e.g. /v1/onchain/search/pools?query=WIF&network=solana
//   POST /v1/rpc                           a Solana JSON-RPC call (three read-only methods)
//   GET  /v1/rugcheck/<mint>               RugCheck's token report
//   GET  /v1/config, POST /v1/admin/config  remote settings (admin.js)

import { getConfig, postConfig, corsHeaders } from "./admin.js";

const PLANS = {
  pro: { base: "https://pro-api.coingecko.com/api/v3", header: "x-cg-pro-api-key" },
  demo: { base: "https://api.coingecko.com/api/v3", header: "x-cg-demo-api-key" },
};

const SOLANA_ADDR = "[1-9A-HJ-NP-Za-km-z]{32,44}";
// Path → seconds to cache, and the query parameters it may carry.
const ROUTES = [
  { re: /^\/onchain\/search\/pools$/, ttl: 120, params: ["query", "network", "include", "page"] },
  { re: new RegExp(`^/onchain/networks/solana/tokens/multi/${SOLANA_ADDR}(,${SOLANA_ADDR}){0,29}$`), ttl: 60, params: ["include"] },
  { re: new RegExp(`^/onchain/networks/solana/tokens/${SOLANA_ADDR}/info$`), ttl: 600, params: [] },
  { re: new RegExp(`^/onchain/networks/solana/tokens/${SOLANA_ADDR}/pools$`), ttl: 120, params: ["include", "page"] },
  // Price history for the trade panel's chart.
  { re: new RegExp(`^/onchain/networks/solana/pools/${SOLANA_ADDR}/ohlcv/(minute|hour|day)$`), ttl: 60, params: ["aggregate", "limit", "currency", "token"] },
  // The first trades after a launch, for spotting bundled launches (Analyst plan and up).
  { re: new RegExp(`^/onchain/networks/solana/tokens/${SOLANA_ADDR}/trades/range$`), ttl: 300, params: ["from", "to", "per_page", "cursor"] },
  // duration: the web app's Trending tabs (5m, 1h, 6h, 24h).
  { re: /^\/onchain\/networks\/solana\/trending_pools$/, ttl: 300, params: ["page", "duration", "include"],
    ttlFor: (qs) => (qs.get("duration") === "5m" ? 60 : null) },
  // Trending lists (tags.js), and the newest launchpad pools (launches.js), which
  // CoinGecko refreshes every 30 seconds: those are kept for 30 seconds only.
  { re: /^\/onchain\/pools\/megafilter$/, ttl: 300, params: ["networks", "sort", "reserve_in_usd_min", "h24_volume_usd_min", "page", "dexes", "include"],
    ttlFor: (qs) => (qs.get("sort") === "pool_created_at_desc" ? 30 : null) },
  { re: /^\/coins\/markets$/, ttl: 600, params: ["vs_currency", "ids", "per_page"] },
];

const json = (status, body, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });

// Sliding one-minute windows. Kept in the Worker's memory, so they are per Worker
// instance: an approximate guard, which is what's needed here.
function limiter() {
  const hits = new Map();
  return (key, perMinute, now = Date.now()) => {
    const list = (hits.get(key) || []).filter((t) => now - t < 60_000);
    if (list.length >= perMinute) { hits.set(key, list); return Math.ceil((60_000 - (now - list[0])) / 1000); }
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
    return 0;
  };
}
const perClient = limiter();
const perIp = limiter();
const upstreamBudget = limiter();

// Solana RPC: only these read-only methods, with Mintsight's parameters.
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const RPC_METHODS = {
  getAccountInfo: (p) => p.length <= 2 && typeof p[0] === "string" && new RegExp(`^${SOLANA_ADDR}$`).test(p[0]),
  getTokenLargestAccounts: (p) => p.length <= 2 && typeof p[0] === "string" && new RegExp(`^${SOLANA_ADDR}$`).test(p[0]),
  // A connected wallet's balances, for "Pay with" on the card's Buy panel.
  getBalance: (p) => p.length <= 2 && typeof p[0] === "string" && new RegExp(`^${SOLANA_ADDR}$`).test(p[0]),
  getTokenAccountsByOwner: (p) =>
    p.length === 3 && typeof p[0] === "string" && new RegExp(`^${SOLANA_ADDR}$`).test(p[0]) &&
    Object.keys(p[1]).length === 1 && TOKEN_PROGRAMS.includes(p[1].programId) &&
    !!p[2] && typeof p[2] === "object" && !Array.isArray(p[2]) && p[2].encoding === "jsonParsed",
  // One launch transaction, to see which launch tool made a token (launchtools.js).
  // Solana's version 1 transactions need maxSupportedTransactionVersion 1.
  getTransaction: (p) => p.length === 2 && typeof p[0] === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(p[0]) &&
    !!p[1] && Object.keys(p[1]).every((k) => ["encoding", "maxSupportedTransactionVersion", "commitment"].includes(k)) &&
    ["json", "jsonParsed"].includes(p[1].encoding) && [0, 1].includes(p[1].maxSupportedTransactionVersion) &&
    [undefined, "confirmed", "finalized"].includes(p[1].commitment),
  getMultipleAccounts: (p) => p.length <= 2 && Array.isArray(p[0]) && p[0].length <= 5 && p[0].every((a) => typeof a === "string" && new RegExp(`^${SOLANA_ADDR}$`).test(a)),
};
export function checkRpc(body) {
  if (!body || body.jsonrpc !== "2.0" || !RPC_METHODS[body.method]) return null;
  const params = Array.isArray(body.params) ? body.params : [];
  if (params[1] != null && (typeof params[1] !== "object" || Array.isArray(params[1]))) return null;
  return RPC_METHODS[body.method](params) ? { jsonrpc: "2.0", id: 1, method: body.method, params } : null;
}

async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The CoinGecko URL for a request, or null if Mintsight doesn't use that endpoint.
export function upstreamPath(url) {
  if (!url.pathname.startsWith("/v1/")) return null;
  const path = url.pathname.slice(3);
  const route = ROUTES.find((r) => r.re.test(path));
  if (!route) return null;
  const qs = new URLSearchParams();
  for (const [k, v] of [...url.searchParams].sort(([a], [b]) => a.localeCompare(b))) {
    if (!route.params.includes(k) || v.length > 400) return null;
    qs.append(k, v);
  }
  return { path, qs: qs.toString(), ttl: route.ttlFor?.(qs) ?? route.ttl };
}

const clientId = (request) => (request.headers.get("x-mintsight-install") || request.headers.get("cf-connecting-ip") || "anon").slice(0, 64);
// The install id is chosen by the client, so it can be rotated; the address Cloudflare
// saw can't be faked. Both limits apply.
const ipOf = (request) => request.headers.get("cf-connecting-ip") || "unknown";

// One cached, rate-limited upstream call. `load` returns { status, body } or a Response.
async function served(request, env, ctx, cacheKey, ttl, budget, load) {
  const cache = globalThis.caches?.default;
  const cached = cache && (await cache.match(cacheKey));
  if (cached) return cached;
  // Each kind of call has its own allowance per install and per network: a page full of
  // cards (CoinGecko) must not leave the wallet without its balances (Solana RPC).
  const rpc = budget.name === "rpc";
  const wait = perClient(`${budget.name}:${clientId(request)}`, Number(rpc ? env.PER_INSTALL_RPC_PER_MIN : env.PER_INSTALL_PER_MIN) || (rpc ? 240 : 60));
  if (wait) return json(429, { error: "Too many requests from this install." }, { "retry-after": String(wait) });
  const ipWait = perIp(`${budget.name}:${ipOf(request)}`, Number(rpc ? env.PER_IP_RPC_PER_MIN : env.PER_IP_PER_MIN) || (rpc ? 600 : 240));
  if (ipWait) return json(429, { error: "Too many requests from this network." }, { "retry-after": String(ipWait) });
  const budgetWait = upstreamBudget(budget.name, budget.perMinute);
  if (budgetWait) return json(429, { error: "Mintsight's shared access is busy." }, { "retry-after": String(budgetWait) });
  const out = await load();
  if (out.status === 200 && cache) ctx.waitUntil(cache.put(cacheKey, out.clone()));
  return out;
}

const ok = (text, ttl) => new Response(text, { status: 200, headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` } });

async function rpcCall(request, env, ctx, url) {
  if (!env.RPC_URL) return json(503, { error: "The proxy has no Solana RPC set." });
  if (!/^https:\/\//.test(env.RPC_URL)) return json(503, { error: "The proxy's RPC_URL must be a full https:// URL." });
  const raw = await request.text();
  if (raw.length > 2000) return json(400, { error: "Request too large." });
  let body;
  try { body = checkRpc(JSON.parse(raw)); } catch { body = null; }
  if (!body) return json(400, { error: "Not a call Mintsight makes." });
  const text = JSON.stringify(body);
  const cacheKey = new Request(`${url.origin}/v1/rpc-cache/${await sha256(text)}`);
  return served(request, env, ctx, cacheKey, 20, { name: "rpc", perMinute: Number(env.RPC_PER_MIN) || 600 }, async () => {
    let res;
    try {
      res = await fetch(env.RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: text, signal: AbortSignal.timeout(10_000) });
    } catch { return json(504, { error: "The Solana RPC didn't answer in time." }); }
    if (res.status === 429) return json(429, { error: "Mintsight's shared access is busy." }, { "retry-after": "10" });
    if (!res.ok) return json(502, { error: `The Solana RPC returned an error (${res.status}).` });
    const out = await res.text();
    // Errors from the node are answered but not cached.
    return /"error"\s*:/.test(out.slice(0, 200)) ? json(200, JSON.parse(out)) : ok(out, 20);
  });
}

// StonkFun's newest launches (stonkfun.xyz/developers: public, no key, automated reads
// allowed), for the web app: StonkFun's API doesn't answer other websites' pages.
async function stonkfun(request, env, ctx, url) {
  const cacheKey = new Request(`${url.origin}/v1/stonkfun/launches`);
  return served(request, env, ctx, cacheKey, 15, { name: "stonkfun", perMinute: Number(env.STONKFUN_PER_MIN) || 120 }, async () => {
    let res;
    try {
      res = await fetch("https://stonkfun.xyz/api/v2/launches/recent?limit=25", { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    } catch { return json(504, { error: "StonkFun didn't answer in time." }); }
    if (!res.ok) return json(502, { error: `StonkFun returned an error (${res.status}).` });
    return ok(await res.text(), 15);
  });
}

// When a token's website domain was registered, from RDAP (rdap.org sends each domain to
// its registry's server; free, no key). A registration date doesn't change, so a found date
// is cached for 30 days and each domain is looked up as rarely as possible: registries
// don't allow heavy automated use. Not found, or a TLD without RDAP: "unknown", cached an hour.
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
export async function domainAge(request, env, ctx, url, domain) {
  if (!DOMAIN.test(domain)) return json(400, { error: "Not a domain." });
  const cacheKey = new Request(`${url.origin}/v1/domain-age/${domain}`);
  return served(request, env, ctx, cacheKey, 3600, { name: "rdap", perMinute: Number(env.RDAP_PER_MIN) || 20 }, async () => {
    const unknown = () => ok(JSON.stringify({ domain, registered: null }), 3600);
    let res;
    // rdap.org refuses requests without a client name; a generic one, nothing about Mintsight's users.
    try {
      res = await fetch(`https://rdap.org/domain/${domain}`, { headers: { accept: "application/rdap+json, application/json", "user-agent": "rdap-client/1.0" }, redirect: "follow", signal: AbortSignal.timeout(10_000) });
    } catch { return unknown(); }
    if (!res.ok || !/^https:/.test(res.url || "https:")) return unknown();
    const text = await res.text();
    if (text.length > 300_000) return unknown();
    let body;
    try { body = JSON.parse(text); } catch { return unknown(); }
    const ev = Array.isArray(body?.events) ? body.events.find((e) => e?.eventAction === "registration") : null;
    const at = ev && Date.parse(ev.eventDate);
    if (!at || at > Date.now() + 86_400_000 || at < Date.UTC(1985, 0, 1)) return unknown();
    return ok(JSON.stringify({ domain, registered: new Date(at).toISOString() }), 30 * 86_400);
  });
}

async function rugcheck(request, env, ctx, url, mint) {
  const cacheKey = new Request(`${url.origin}/v1/rugcheck/${mint}`);
  return served(request, env, ctx, cacheKey, 300, { name: "rugcheck", perMinute: Number(env.RUGCHECK_PER_MIN) || 60 }, async () => {
    const headers = { accept: "application/json" };
    if (env.RUGCHECK_API_KEY) {
      // RugCheck doesn't document which header carries the key; RUGCHECK_AUTH picks it.
      if (env.RUGCHECK_AUTH === "bearer") headers.authorization = `Bearer ${env.RUGCHECK_API_KEY}`;
      else if (env.RUGCHECK_AUTH === "authorization") headers.authorization = env.RUGCHECK_API_KEY; // RugCheck's Swagger: the key itself in Authorization
      else headers["x-api-key"] = env.RUGCHECK_API_KEY;
    }
    const report = `https://api.rugcheck.xyz/v1/tokens/${mint}/report`;
    let res, keyed = !!env.RUGCHECK_API_KEY, refused = "";
    try {
      res = await fetch(report, { headers, signal: AbortSignal.timeout(12_000) });
      // The report is public: if RugCheck refuses the key, ask again without it.
      if ((res.status === 401 || res.status === 403) && env.RUGCHECK_API_KEY) {
        keyed = false;
        refused = String(res.status);
        res = await fetch(report, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12_000) });
      }
    } catch { return json(504, { error: "RugCheck didn't answer in time." }); }
    if (res.status === 429) return json(429, { error: "RugCheck is busy." }, { "retry-after": res.headers.get("retry-after") || "30" });
    if (res.status === 404 || res.status === 400) return json(404, { error: "RugCheck has no report for this token." });
    if (!res.ok) return json(502, { error: `RugCheck returned an error (${res.status}).` });
    const out = ok(await res.text(), 300);
    // Whether the key was accepted, and RugCheck's status code if it wasn't (no body or key).
    out.headers.set("x-mintsight-rugcheck", keyed ? "key" : refused ? `public; key refused ${refused}` : "public");
    return out;
  });
}

// The web app (app.mintsight.fun) runs Mintsight's own code in the page, so it calls this
// proxy from the browser: its origins may read the data routes (never the admin route,
// which has its own list). APP_ORIGINS overrides the list, comma-separated.
export function appCors(request, env) {
  const origin = request.headers.get("origin") || "";
  const allowed = String(env.APP_ORIGINS || "https://app.mintsight.fun").split(",").map((x) => x.trim()).filter(Boolean);
  return allowed.includes(origin)
    ? { "access-control-allow-origin": origin, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type, x-mintsight-install", "access-control-expose-headers": "retry-after", "access-control-max-age": "86400", vary: "origin" }
    : {};
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/v1/") && !url.pathname.startsWith("/v1/admin/")) {
      const cors = appCors(request, env);
      if (request.method === "OPTIONS") return new Response(null, { status: cors["access-control-allow-origin"] ? 204 : 403, headers: cors });
      const res = await route(request, env, ctx, url);
      if (!cors["access-control-allow-origin"]) return res;
      const out = new Response(res.body, res); // cached responses can't be changed in place
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      return out;
    }
    return route(request, env, ctx, url);
  },
};

async function route(request, env, ctx, url) {
  {
    if (url.pathname === "/" || url.pathname === "/health") return json(200, { ok: true });
    if (url.pathname === "/v1/admin/config") {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env) });
      if (request.method !== "POST") return json(405, { error: "Use POST." }, { allow: "POST" });
      const res = await postConfig(request, env);
      if (res.status === 200) ctx.waitUntil(globalThis.caches?.default?.delete(new Request(`${url.origin}/v1/config`)) ?? Promise.resolve());
      return res;
    }
    if (url.pathname === "/v1/config" && request.method === "GET") {
      // Cached for a minute, so installs checking for settings don't use up KV reads.
      const cache = globalThis.caches?.default;
      const key = new Request(`${url.origin}/v1/config`);
      const hit = cache && (await cache.match(key));
      if (hit) return hit;
      const res = await getConfig(request, env);
      if (cache) ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    }
    if (url.pathname === "/v1/rpc") {
      return request.method === "POST" ? rpcCall(request, env, ctx, url) : json(405, { error: "Use POST." }, { allow: "POST" });
    }
    if (request.method !== "GET") return json(405, { error: "Only GET is supported." }, { allow: "GET" });
    if (url.pathname === "/v1/stonkfun/launches") return stonkfun(request, env, ctx, url);
    const dom = url.pathname.match(/^\/v1\/domain-age\/([^/]+)$/);
    if (dom) return domainAge(request, env, ctx, url, dom[1].toLowerCase());
    const rug = url.pathname.match(new RegExp(`^/v1/rugcheck/(${SOLANA_ADDR})$`));
    if (rug) return rugcheck(request, env, ctx, url, rug[1]);

    const target = upstreamPath(url);
    if (!target) return json(404, { error: "Not an endpoint Mintsight uses." });
    if (!env.CG_API_KEY) return json(503, { error: "The proxy has no CoinGecko key yet." });

    const cacheKey = new Request(`${url.origin}/v1${target.path}${target.qs ? `?${target.qs}` : ""}`);
    return served(request, env, ctx, cacheKey, target.ttl, { name: "coingecko", perMinute: Number(env.UPSTREAM_PER_MIN) || 400 }, async () => {
      const plan = PLANS[env.CG_PLAN] || PLANS.pro;
      let res;
      try {
        res = await fetch(`${plan.base}${target.path}${target.qs ? `?${target.qs}` : ""}`, {
          headers: { accept: "application/json", [plan.header]: env.CG_API_KEY },
          signal: AbortSignal.timeout(12_000),
        });
      } catch {
        return json(504, { error: "CoinGecko didn't answer in time." });
      }
      // Never pass CoinGecko's own error bodies or headers back: just the status.
      if (res.status === 401 || res.status === 403) return json(502, { error: "The proxy's CoinGecko key was rejected." });
      if (res.status === 429) return json(429, { error: "Mintsight's shared access is busy." }, { "retry-after": res.headers.get("retry-after") || "30" });
      if (res.status === 404) return json(404, { error: "Not found on CoinGecko." });
      if (!res.ok) return json(502, { error: `CoinGecko returned an error (${res.status}).` });
      return ok(await res.text(), target.ttl);
    });
  }
}
