// Live launches for the popup and side panel: the newest pools on Solana launchpads, from
// CoinGecko's pool megafilter (Analyst plan and above), with each token's bonding-curve
// progress from one tokens/multi call. CoinGecko refreshes the megafilter every 30 seconds.
//
// StonkFun's own public feed is merged in (stonkfun.xyz/developers: no key, 240 reads a
// minute per IP, automated reads allowed by its terms). StonkFun launches run on Raydium
// LaunchLab, so CoinGecko already lists them, as "LaunchLab": the feed names them, adds
// the coin they're paired with (SOL, a tokenized stock like NVDAx, another coin) and the
// holder-reward transfer tax many carry, and shows a launch before CoinGecko indexes it.
import { cg, tokensMulti } from "./coingecko.js";
import { dbcLaunchpads } from "./dbc.js";

const STONK = "https://stonkfun.xyz/api/v2/launches/recent?limit=25";
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// StonkFun's newest launches, in the same row shape. Never throws: a failed read is [].
export async function stonkLaunches(fetchFn = fetch) {
  try {
    const res = await fetchFn(STONK, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return [];
    const body = await res.json();
    const d = body?.data ?? body; // v2 answers unwrapped; v1 wraps in { data }
    const pools = d?.pools;
    if (!Array.isArray(pools) || d.degraded) return [];
    return pools.filter((p) => MINT.test(p?.mint || "")).map((p) => ({
      pool: MINT.test(p.pool || "") ? p.pool : null,
      mint: p.mint,
      symbol: String(p.symbol || "?").slice(0, 24),
      name: p.name ? String(p.name).slice(0, 60) : null,
      image: null, // the popup reads the logo from the token's onchain metadata
      launchpad: "StonkFun",
      launchpadId: null,
      createdAt: p.createdAt ? Date.parse(p.createdAt) || null : null,
      marketCap: num(p.marketCapUsd) ?? num(p.fdvUsd),
      buys: null,
      sells: null,
      buyers: null,
      // StonkFun gives a fraction (0.9 = 90%); the list uses percent.
      progress: num(p.graduationProgress) == null ? null : Math.max(0, Math.min(100, num(p.graduationProgress) * 100)),
      graduated: p.status === "graduated",
      taxBps: Number.isInteger(p.transferTaxBps) && p.transferTaxBps > 0 && p.transferTaxBps <= 10_000 ? p.transferTaxBps : 0,
      pairedWith: p.quoteSymbol && p.quoteSymbol !== "SOL" ? String(p.quoteSymbol).slice(0, 16) : null,
    }));
  } catch {
    return [];
  }
}

// CoinGecko's rows and StonkFun's, one row per token, newest first. A token in both keeps
// CoinGecko's figures (buys, curve progress) and takes StonkFun's name, tax and pair.
export function mergeLaunches(cgList, stonkList) {
  const byMint = new Map(cgList.map((x) => [x.mint, x]));
  for (const s of stonkList) {
    const c = byMint.get(s.mint);
    if (c) Object.assign(c, { launchpad: "StonkFun", taxBps: s.taxBps, pairedWith: s.pairedWith, progress: c.progress ?? s.progress });
    else byMint.set(s.mint, s);
  }
  return [...byMint.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

const DEXES = ["pump-fun", "raydium-launchlab", "meteora-dbc", "boop-fun", "letsbonk-fun", "moonit", "heaven"];
const NAMES = { "pump-fun": "pump.fun", "raydium-launchlab": "LaunchLab", "meteora-dbc": "Meteora", "boop-fun": "boop.fun", "letsbonk-fun": "LetsBonk", moonit: "Moonit", heaven: "Heaven" };
const num = (v) => (v == null || v === "" || !isFinite(Number(v)) ? null : Number(v));
const addrOf = (id) => String(id || "").replace(/^solana_/, "");

// MS_STONK_FETCH: the web app reads StonkFun's feed through Mintsight's proxy, since
// StonkFun's API doesn't allow reads from other websites' pages.
export async function launches() {
  const stonk = stonkLaunches(globalThis.MS_STONK_FETCH || fetch);
  let res;
  try {
    res = await cg("/pools/megafilter",
      { networks: "solana", dexes: DEXES.join(","), sort: "pool_created_at_desc", include: "base_token", page: 1 }, 25_000);
  } catch (e) {
    // CoinGecko busy or no Analyst key: StonkFun's launches alone, rather than nothing.
    const only = await stonk;
    if (!only.length) throw e;
    return { at: Date.now(), list: only, partial: "coingecko" };
  }
  const tokens = new Map((res?.included || []).filter((x) => x.type === "token").map((x) => [x.attributes?.address, x.attributes]));
  const list = (res?.data || []).map((p) => {
    const a = p.attributes || {};
    const mint = addrOf(p.relationships?.base_token?.data?.id);
    const t = tokens.get(mint) || {};
    const dex = p.relationships?.dex?.data?.id || null;
    const tx = a.transactions?.h1 || {};
    const image = typeof t.image_url === "string" && t.image_url.startsWith("https://") && !/missing/.test(t.image_url) ? t.image_url : null;
    return {
      pool: a.address,
      mint,
      symbol: t.symbol || String(a.name || "").split(" / ")[0] || "?",
      name: t.name || null,
      image,
      launchpad: NAMES[dex] || null,
      launchpadId: dex === "pump-fun" ? "pump-fun" : null,
      dex,
      createdAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
      marketCap: num(a.market_cap_usd) ?? num(a.fdv_usd),
      buys: num(tx.buys) ?? 0,
      sells: num(tx.sells) ?? 0,
      buyers: num(tx.buyers),
      progress: null,
      graduated: false,
    };
  }).filter((x) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x.mint));

  // Meteora's curve is shared by many launchpads: name the one each launch came from.
  const dbcRows = list.filter((x) => x.dex === "meteora-dbc" && x.pool);
  const [multi, dbc] = await Promise.all([
    // Bonding-curve progress, in one call for up to 30 tokens.
    tokensMulti(list.slice(0, 30).map((x) => x.mint)).catch(() => null),
    dbcLaunchpads(dbcRows.map((x) => x.pool)),
  ]);
  for (const row of dbcRows) {
    const l = dbc.get(row.pool);
    if (l) Object.assign(row, { launchpad: l.launchpad, direct: l.direct });
  }
  for (const t of multi?.data || []) {
    const lp = t.attributes?.launchpad_details;
    const row = list.find((x) => x.mint === t.attributes?.address);
    if (!row || !lp) continue;
    row.graduated = lp.completed === true;
    row.progress = num(lp.graduation_percentage);
  }
  return { at: Date.now(), list: mergeLaunches(list, await stonk) };
}
