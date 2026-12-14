// RugCheck's public token report (api.rugcheck.xyz, no key needed): who created a
// token, what else that wallet launched, whether it has rugged before, liquidity
// locks, insiders and RugCheck's own risk findings. Used to add to CoinGecko's data,
// only for the token open on the card, to stay well inside RugCheck's rate limit.

import { proxyUrl, proxyFetch } from "./proxy.js";

const BASE = "https://api.rugcheck.xyz/v1";
const TTL = 5 * 60_000;
const cache = new Map(); // mint -> { at, data }
const inflight = new Map();
let nextSlot = 0; // at most one request a second

async function slot() {
  const wait = nextSlot - Date.now();
  nextSlot = Math.max(Date.now(), nextSlot) + 1000;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

const LP_TOKEN_POOLS = new Set(["raydium", "raydium_cpmm", "meteora", "meteora_damm_v2", "pump_fun", "pump_fun_amm"]);

const num = (v) => (v == null || v === "" || !isFinite(Number(v)) ? null : Number(v));

export async function rugReport(mint) {
  const hit = cache.get(mint);
  if (hit && Date.now() - hit.at < TTL) return hit.data;
  if (inflight.has(mint)) return inflight.get(mint);
  const job = (async () => {
    // Through Mintsight's proxy when there is one: it caches reports and holds the key.
    const res = proxyUrl()
      ? await proxyFetch(`/rugcheck/${encodeURIComponent(mint)}`, { headers: { accept: "application/json" } })
      : (await slot(), await fetch(`${BASE}/tokens/${encodeURIComponent(mint)}/report`, { headers: { accept: "application/json" } }));
    if (res.status === 429) throw Object.assign(new Error("RugCheck is busy. Try again in a minute."), { code: "rate_limited" });
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) throw new Error(`RugCheck returned an error (${res.status}).`);
    const data = summarize(await res.json());
    cache.set(mint, { at: Date.now(), data });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return data;
  })();
  inflight.set(mint, job);
  try {
    return await job;
  } finally {
    inflight.delete(mint);
  }
}

// Keep only what the card shows.
function summarize(r) {
  // Locked share of liquidity, weighted by each market's locked USD value.
  let lockedUsd = 0, totalUsd = 0;
  for (const m of r.markets || []) {
    const lp = m.lp || {};
    const usd = (num(lp.baseUSD) || 0) + (num(lp.quoteUSD) || 0);
    // Only pools that issue LP tokens can have them locked or burned. Concentrated
    // pools (Orca, Raydium CLMM, Meteora DLMM) show 0%, which would read as "unlocked".
    if (!usd || !num(lp.lpTotalSupply) || !LP_TOKEN_POOLS.has(m.marketType)) continue;
    totalUsd += usd;
    lockedUsd += usd * ((num(lp.lpLockedPct) || 0) / 100);
  }
  const creatorTokens = (r.creatorTokens || [])
    .filter((t) => t.mint !== r.mint)
    .map((t) => ({ mint: t.mint, marketCap: num(t.marketCap), createdAt: t.createdAt ? Date.parse(t.createdAt) : null }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  // The biggest single holder that is a person or project, not a pool or lock: pool vaults
  // (and the pump.fun bonding curve) hold much of the supply by design. The creator has its
  // own line on the card, so it's left out here too.
  const known = r.knownAccounts || {};
  const pools = new Set();
  for (const m of r.markets || []) {
    for (const id of [m.pubkey, m.liquidityA, m.liquidityB, m.liquidityAAccount?.owner, m.liquidityBAccount?.owner]) if (id) pools.add(id);
  }
  const skip = (id) => !id || pools.has(id) || ["AMM", "LOCKER", "CREATOR"].includes(known[id]?.type);
  const top = (r.topHolders || [])
    .filter((x) => num(x.pct) != null && x.owner !== r.creator && !skip(x.owner) && !skip(x.address))
    .sort((a, b) => b.pct - a.pct)[0];
  return {
    creator: r.creator || null,
    // The top 20 holders by owner, to see whether a launch bundle still holds.
    holders: (r.topHolders || []).filter((x) => x.owner && num(x.pct) != null).map((x) => ({ owner: x.owner, pct: num(x.pct) })),
    topHolder: top ? { owner: top.owner, pct: num(top.pct), insider: !!top.insider } : null,
    creatorBalancePct: r.creatorBalance && r.token?.supply ? (Number(r.creatorBalance) / Number(r.token.supply)) * 100 : r.creatorBalance === 0 ? 0 : null,
    creatorTokens: creatorTokens.slice(0, 5),
    creatorTokenCount: creatorTokens.length,
    risks: (r.risks || []).map((x) => ({ name: x.name, value: x.value || "", description: x.description || "", level: x.level || "warn" })),
    scoreNormalised: num(r.score_normalised),
    rugged: !!r.rugged,
    lpLockedPct: totalUsd ? (lockedUsd / totalUsd) * 100 : null,
    insiders: num(r.graphInsidersDetected) || 0,
    insiderHolders: (r.topHolders || []).filter((h) => h.insider).length,
    metadataMutable: r.tokenMeta?.mutable ?? null,
    transferFeePct: num(r.transferFee?.pct) || 0,
    launchpad: r.launchpad?.name || null,
    deployPlatform: r.deployPlatform && r.deployPlatform !== "unknown" ? r.deployPlatform : null,
    totalHolders: num(r.totalHolders),
    url: `https://rugcheck.xyz/tokens/${r.mint}`,
  };
}
