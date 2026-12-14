// Tags on the card: what a token is (stablecoin, tokenized stock, commodity, ETF,
// major) and what its market is doing (trending, top gainer or loser, new).
// All from CoinGecko. Gainers and losers use the megafilter, which needs a paid plan.
import { cg, planInfo } from "./coingecko.js";

const LIST_TTL = 5 * 60_000;

// Well-known Solana stablecoins; CoinGecko's onchain categories don't always mark them.
const STABLECOINS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB", // USD1
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", // USDG
]);
const ETF_NAME = /\b(S&P|SP500|S&P 500|Nasdaq|Russell|Dow|ETF|Index|Treasur(y|ies)|Bond)\b/i;
const COMMODITY_NAME = /\b(gold|silver|oil|commodit\w*)\b/i;

const num = (v) => (v == null || v === "" || !isFinite(Number(v)) ? null : Number(v));
const baseOf = (pool) => pool.relationships?.base_token?.data?.id?.replace(/^solana_/, "");

// A ranked list of base tokens (first pool wins), cached for a few minutes. When it
// expires, the old list is still used while a fresh one loads, so a card never waits on it.
const lists = new Map(); // key -> { at, promise, last }
function rankedList(key, load) {
  const hit = lists.get(key);
  if (hit && Date.now() - hit.at < LIST_TTL) return hit.last || hit.promise;
  const promise = load().catch(() => hit?.last || new Map());
  const entry = { at: Date.now(), promise, last: hit?.last || null };
  promise.then((m) => { entry.last = m; });
  lists.set(key, entry);
  return entry.last || promise;
}

const trending = () =>
  rankedList("trending", async () => {
    const res = await cg("/networks/solana/trending_pools", { page: 1 }, LIST_TTL);
    const ranks = new Map();
    for (const p of res?.data || []) {
      const t = baseOf(p);
      if (t && !ranks.has(t)) ranks.set(t, { rank: ranks.size + 1 });
    }
    return ranks;
  });

// Top 100 Solana pools by 24h price change, among pools with real liquidity and volume.
const movers = (dir) =>
  rankedList(`movers-${dir}`, async () => {
    const ranks = new Map();
    for (let page = 1; page <= 5; page++) {
      const res = await cg("/pools/megafilter", {
        networks: "solana",
        sort: `h24_price_change_percentage_${dir}`,
        reserve_in_usd_min: 50_000,
        h24_volume_usd_min: 50_000,
        page,
      }, LIST_TTL);
      for (const p of res?.data || []) {
        const t = baseOf(p);
        const pct = num(p.attributes?.price_change_percentage?.h24);
        if (t && pct != null && !ranks.has(t) && (dir === "desc" ? pct > 0 : pct < 0)) ranks.set(t, { rank: ranks.size + 1, pct });
      }
      if ((res?.data || []).length < 20) break;
    }
    return ranks;
  });

// Market cap rank for tokens listed on CoinGecko (one call for all of them).
async function marketCapRanks(ids) {
  if (!ids.length) return new Map();
  const res = await cg("/coins/markets", { vs_currency: "usd", ids: ids.join(","), per_page: 250 }, 10 * 60_000, "");
  return new Map((res || []).map((c) => [c.id, num(c.market_cap_rank)]));
}

function kindOf(c) {
  const cats = (c.categories || []).join(" | ");
  const name = `${c.name || ""} ${c.symbol || ""}`;
  if (STABLECOINS.has(c.address) || /stablecoin/i.test(cats)) return { type: "stablecoin" };
  if (/commodit|gold|silver/i.test(cats) || (/tokenized/i.test(cats) && COMMODITY_NAME.test(name))) return { type: "commodity" };
  if (/\betf\b/i.test(cats) || (/tokenized stock/i.test(cats) && ETF_NAME.test(name))) return { type: "etf" };
  if (/tokenized stock/i.test(cats)) return { type: "stock" };
  return null;
}

// Adds `tags` to every candidate, in the design's priority order:
// category, trending, gainer or loser, new, major. Never fails the report.
// A list that isn't loaded yet doesn't hold up the card: after a short wait the card goes
// without that tag, and the list keeps loading for the next one.
const TAG_WAIT = 300;
const within = (p) => Promise.race([Promise.resolve(p).catch(() => new Map()), new Promise((r) => setTimeout(() => r(new Map()), TAG_WAIT))]);

// Loads the market-wide lists ahead of the first card (when the extension starts).
export async function warmTags() {
  const { paid } = await planInfo();
  trending();
  if (paid) { movers("desc"); movers("asc"); }
}

export async function addTags(candidates) {
  const { paid } = await planInfo();
  const ids = [...new Set(candidates.map((c) => c.coingeckoId).filter(Boolean))].slice(0, 50);
  const [trend, up, down, mcap] = await Promise.all([
    within(trending()),
    paid ? within(movers("desc")) : new Map(),
    paid ? within(movers("asc")) : new Map(),
    within(marketCapRanks(ids)),
  ]);
  for (const c of candidates) {
    const tags = [];
    const kind = kindOf(c);
    if (kind) tags.push(kind);
    if (trend.has(c.address)) tags.push({ type: "trending", rank: trend.get(c.address).rank });
    if (up.has(c.address)) tags.push({ type: "gainer", rank: up.get(c.address).rank, pct: up.get(c.address).pct });
    else if (down.has(c.address)) tags.push({ type: "loser", rank: down.get(c.address).rank, pct: down.get(c.address).pct });
    if (c.launchedAt && Date.now() - c.launchedAt < 24 * 3_600_000) tags.push({ type: "new", since: c.launchedAt });
    const rank = c.coingeckoId ? mcap.get(c.coingeckoId) : null;
    if (rank && rank <= 100 && kind?.type !== "stablecoin") tags.push({ type: "major", rank });
    c.tags = tags;
  }
}
