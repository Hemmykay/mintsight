// CoinGecko API client for the onchain (GeckoTerminal) endpoints on Solana.
// Handles the plan's base URL and key header, pacing, caching and errors.
// A user's own key goes straight to CoinGecko; without one, calls go through
// Mintsight's proxy, which holds Mintsight's key.
import { proxyUrl, proxyFetch } from "./proxy.js";

const PLANS = {
  pro: { base: "https://pro-api.coingecko.com/api/v3", header: "x-cg-pro-api-key", perMinute: 450 },
  demo: { base: "https://api.coingecko.com/api/v3", header: "x-cg-demo-api-key", perMinute: 28 },
  // Through Mintsight's proxy: its own limits apply; this just keeps one install polite.
  proxy: { perMinute: 60 },
};

export class CgError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const cache = new Map(); // url -> { at, ttl, data }
const inflight = new Map(); // url -> Promise
let recent = []; // timestamps of recent requests, for pacing

// A new key or plan must not be answered from the old key's cache.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && (changes.cgApiKey || changes.cgPlan)) cache.clear();
});

async function settings() {
  return chrome.storage.sync.get({ cgApiKey: "", cgPlan: "pro" });
}

// Where calls go: the user's own key, Mintsight's proxy, or nowhere yet.
async function source() {
  const s = await settings();
  if (s.cgApiKey) return { via: "own", key: s.cgApiKey, plan: s.cgPlan === "demo" ? "demo" : "pro" };
  if (proxyUrl()) return { via: "proxy", plan: globalThis.MS_PROXY?.plan === "demo" ? "demo" : "pro" };
  return { via: null, plan: "pro" };
}

// True when Mintsight can look tokens up (own key or the proxy).
export async function hasKey() {
  return !!(await source()).via;
}

// paid: paid-plan endpoints are available. lean: load details only for the token
// being looked at (the free Demo plan, and the proxy, which everyone shares).
export async function planInfo() {
  const s = await source();
  return { via: s.via, paid: s.plan !== "demo", lean: s.via === "proxy" || s.plan === "demo" };
}

async function pace(perMinute) {
  for (;;) {
    const now = Date.now();
    recent = recent.filter((t) => now - t < 60_000);
    if (recent.length < perMinute) {
      recent.push(now);
      return;
    }
    await new Promise((r) => setTimeout(r, 60_000 - (now - recent[0]) + 50));
  }
}

// GET an onchain endpoint, e.g. cg("/search/pools", { query: "WIF", network: "solana" }).
// Pass root "" for CoinGecko's main (non-onchain) endpoints, e.g. "/coins/markets".
export async function cg(path, params = {}, ttlMs = 60_000, root = "/onchain") {
  const src = await source();
  if (!src.via) throw new CgError("no_key", "Add your CoinGecko API key in Mintsight settings.");
  const viaProxy = src.via === "proxy";
  const plan = viaProxy ? PLANS.proxy : PLANS[src.plan];

  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== "")).toString();
  const rel = `${root}${path}${qs ? `?${qs}` : ""}`;
  const url = viaProxy ? `proxy:${rel}` : `${plan.base}${rel}`;

  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.data;
  if (inflight.has(url)) return inflight.get(url);

  const job = (async () => {
    await pace(plan.perMinute);
    const res = await (viaProxy
      ? proxyFetch(rel, { headers: { accept: "application/json" } })
      : fetch(url, { headers: { accept: "application/json", [plan.header]: src.key }, signal: AbortSignal.timeout(15_000) }))
      .catch((e) => { throw e?.name === "TimeoutError" ? new CgError("timeout", "CoinGecko didn't answer in time. Hover again to retry.") : new CgError("network", "Couldn't reach CoinGecko. Check your connection."); });
    if (!viaProxy && (res.status === 401 || res.status === 403)) {
      throw new CgError("bad_key", `CoinGecko rejected the API key. Check it, and that the plan in settings (${src.plan === "demo" ? "Demo" : "paid"}) matches your key.`);
    }
    if (res.status === 429) {
      throw new CgError("rate_limited", viaProxy
        ? "Mintsight's shared CoinGecko access is busy. Try again in a minute, or add your own key in settings."
        : "CoinGecko's rate limit was reached. Try again in a minute.");
    }
    if (viaProxy && (res.status === 502 || res.status === 503 || res.status === 504)) {
      throw new CgError("http", "Mintsight's data service couldn't reach CoinGecko. Try again in a minute.");
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new CgError("http", `CoinGecko returned an error (${res.status}).`);
    const data = await res.json();
    cache.set(url, { at: Date.now(), ttl: ttlMs, data });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return data;
  })();
  inflight.set(url, job);
  try {
    return await job;
  } finally {
    inflight.delete(url);
  }
}

// Endpoints used by Mintsight -------------------------------------------------

export const searchPools = (query, page = 1) =>
  cg("/search/pools", { query, network: "solana", include: "base_token,dex", page }, 120_000);

export const tokensMulti = (addresses) =>
  cg(`/networks/solana/tokens/multi/${addresses.map(encodeURIComponent).join(",")}`, { include: "top_pools" }, 60_000);

export const tokenInfo = (address) => cg(`/networks/solana/tokens/${encodeURIComponent(address)}/info`, {}, 600_000);

export const tokenPools = (address) =>
  cg(`/networks/solana/tokens/${encodeURIComponent(address)}/pools`, { include: "dex", page: 1 }, 120_000);

// Price history of a pool, for the trade panel's chart: candles in USD for `token` (an address, "base" or "quote").
export const poolOhlcv = (pool, timeframe, aggregate, limit, token) =>
  cg(`/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/${timeframe}`, { aggregate, limit, currency: "usd", token }, 60_000);
