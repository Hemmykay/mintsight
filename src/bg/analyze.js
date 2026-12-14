// Turns CoinGecko onchain data into the answers people want when they see a
// Solana token on X: which token with this ticker came first, which are
// copycats, how much liquidity each has, who launched it and on which launchpad.

import { dbcLaunchpads } from "./dbc.js";
import { addTags } from "./tags.js";
import { cg, searchPools, tokensMulti, tokenInfo, tokenPools, planInfo } from "./coingecko.js";
import { onchainMeta } from "./metadata.js";
import { searchTokens, tokensByMint } from "./jupiter.js";
import { curveLiquidity } from "./curves.js";
import { tickerLooksLike, sameName } from "./lookalike.js";

const MAX_CANDIDATES = 8;

// Launchpads, by the DEX id CoinGecko gives their bonding-curve pools.
export const LAUNCHPADS = {
  "pump-fun": "pump.fun",
  "letsbonk-fun": "LetsBonk",
  "bags-fm": "Bags",
  "boop-fun": "Boop",
  moonshot: "Moonshot",
  moonit: "Moonit",
  "raydium-launchlab": "Raydium LaunchLab",
  "meteora-dbc": "Meteora bonding curve",
  "daos-fun": "daos.fun",
  heaven: "Heaven",
  memefun: "memefun",
  stonkfun: "stonkfun",
  "printr-v2": "Printr",
  wavebreak: "Wavebreak",
  "token-mill": "Token Mill",
  "virtuals-solana": "Virtuals",
  "clanker-solana": "Clanker",
  "easya-kickstart": "EasyA Kickstart",
};

// CoinGecko category names that name a launchpad more precisely than the DEX
// (several launchpads, such as Believe, run on Meteora's bonding curve).
const CATEGORY_LAUNCHPADS = [
  [/pump\s*fun/i, "pump-fun", "pump.fun"],
  [/bonk/i, "letsbonk-fun", "LetsBonk"],
  [/\bbags\b/i, "bags-fm", "Bags"],
  [/boop/i, "boop-fun", "Boop"],
  [/believe/i, "meteora-dbc", "Believe"],
  [/moonshot/i, "moonshot", "Moonshot"],
  [/launchlab/i, "raydium-launchlab", "Raydium LaunchLab"],
  [/daos/i, "daos-fun", "daos.fun"],
];

// Vanity mint suffixes some launchpads give every token.
const SUFFIX_LAUNCHPADS = [
  [/pump$/, "pump-fun"],
  [/bonk$/, "letsbonk-fun"],
  [/BAGS$/, "bags-fm"],
  [/boop$/, "boop-fun"],
];

const DEX_NAMES = {
  pumpswap: "PumpSwap",
  raydium: "Raydium",
  "raydium-clmm": "Raydium CLMM",
  "raydium-cp": "Raydium CPMM",
  orca: "Orca",
  meteora: "Meteora",
  "meteora-damm-v2": "Meteora DAMM v2",
  "meteora-dlmm-pro": "Meteora DLMM",
  ...LAUNCHPADS,
};

export const dexName = (id) =>
  DEX_NAMES[id] || (id || "").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

// "$WIF" and "wif" both mean WIF.
export const normSymbol = (s) => (s || "").replace(/^\$/, "").trim().toUpperCase();

const num = (v) => (v == null || v === "" ? null : Number(v));
const idOf = (rel) => rel?.data?.id || "";
const addrOf = (id) => id.replace(/^solana_/, "");

// ---------------------------------------------------------------------------

// ---- Top coins ---------------------------------------------------------------
// "$ETH" in a post means Ethereum, not a Solana meme that took the ticker. For CoinGecko's
// 250 biggest coins, the cashtag is that coin: its own Solana token when CoinGecko links
// one to it ($TRUMP, $JUP, $BONK), else a bridged version CoinGecko also links to it
// ($ETH: Ether by Wormhole), else nothing: the cashtag is left to X. Every other
// same-ticker token is ignored, so Mintsight never lends a lookalike the big coin's name.
const SAME_COIN = { solana: "wrapped-solana" }; // SOL itself trades on Solana as wrapped SOL
const BRIDGE_WORD = /(^|-)(wormhole|portal|sollet|allbridge|bridged|wrapped|sunrise)(-|$)/;

async function topCoins() {
  const list = await cg("/coins/markets", { vs_currency: "usd", per_page: 250 }, 6 * 3_600_000, "");
  const out = new Map();
  for (const c of list || []) {
    const sym = normSymbol(c.symbol);
    const had = out.get(sym);
    if (sym && (!had || (c.market_cap_rank || 1e9) < (had.rank || 1e9))) out.set(sym, { id: c.id, name: c.name, rank: c.market_cap_rank });
  }
  return out;
}

// The coin a top-250 ticker stands for, or null when the ticker isn't one of them.
// Returns { coin, token } with token null when the coin has no Solana version.
async function topCoinFor(sym, candidates) {
  const coin = (await topCoins().catch(() => null))?.get(sym);
  if (!coin) return null;
  // CoinGecko's id for each same-ticker token, verified and most liquid first.
  const list = [...candidates].sort((a, b) => (!!b.verified - !!a.verified) || (b.liq || 0) - (a.liq || 0)).slice(0, 30);
  const missing = list.filter((c) => c.coingeckoId === undefined).map((c) => c.address);
  if (missing.length) {
    const res = await tokensMulti(missing);
    const ids = new Map((res?.data || []).map((t) => [t.attributes.address, t.attributes.coingecko_coin_id || null]));
    for (const c of list) if (c.coingeckoId === undefined) c.coingeckoId = ids.get(c.address) ?? null;
  }
  const own = SAME_COIN[coin.id] || coin.id;
  const parts = coin.id.split("-");
  const bridged = (id) => !!id && BRIDGE_WORD.test(id) && parts.every((w) => id.split("-").includes(w));
  const token = list.find((c) => c.coingeckoId === own) || list.find((c) => bridged(c.coingeckoId)) || null;
  return { coin, token, bridged: !!token && token.coingeckoId !== own };
}
const tokenOut = ({ address, name, symbol, image }) => ({ address, name, symbol, image });

// Cheap check used to decide whether to highlight a $TICKER on the page.
// For a top coin's ticker it also says which coin that is (`top`): see topCoinFor.
export async function tickerExists(symbol) {
  const sym = normSymbol(symbol);
  const [res, jup] = await Promise.all([searchPools(sym, 1), searchTokens(sym)]);
  const tokens = new Map((res?.included || []).filter((i) => i.type === "token").map((i) => [i.id, i.attributes]));
  // The most liquid matching token: its logo goes in front of the cashtag. Jupiter's
  // liquidity wins over CoinGecko's pool reserve (see liquidityOf), and a token Jupiter
  // verified beats an unverified one with more liquidity.
  const byAddr = new Map();
  for (const p of res?.data || []) {
    const id = idOf(p.relationships?.base_token);
    const t = tokens.get(id);
    if (normSymbol(t?.symbol) !== sym) continue;
    const address = t.address || id?.replace(/^solana_/, "");
    const liq = Number(p.attributes?.reserve_in_usd) || 0;
    const had = byAddr.get(address);
    if (!had || liq > had.liq) byAddr.set(address, { liq, address, name: t.name, symbol: t.symbol, coingeckoId: t.coingecko_coin_id || null, image: t.image_url && !/missing/.test(t.image_url) ? t.image_url : null });
  }
  // Tokens that carry this ticker onchain now, which CoinGecko may list under an old one.
  for (const t of jup) {
    if (normSymbol(t.symbol) !== sym) continue;
    const had = byAddr.get(t.address);
    if (had) Object.assign(had, { verified: t.jupVerified, liq: t.liquidity ?? had.liq }); // keep CoinGecko's logo
    else byAddr.set(t.address, { liq: t.liquidity || 0, verified: t.jupVerified, address: t.address, name: t.name, symbol: t.symbol, image: t.image });
  }
  const top = await topCoinFor(sym, byAddr.values());
  if (top) {
    const t = top.token && tokenOut(top.token);
    return { ...(t || {}), top: { id: top.coin.id, name: top.coin.name, rank: top.coin.rank, solana: !!t && !top.bridged, bridge: top.bridged ? t.address : null } };
  }
  let best = null;
  for (const c of byAddr.values()) {
    if (!best || (!!c.verified !== !!best.verified ? c.verified : c.liq > best.liq)) best = c;
  }
  if (!best) return null;
  return tokenOut(best);
}

// X maps some cashtags to a coin on its own chain ($ZEC is Zcash, $HYPE is Hyperliquid),
// but many of those coins also trade on Solana, bridged (Sunrise, Wormhole, …). This
// finds that Solana version: a token with the same ticker that Jupiter has verified and
// that has real liquidity. A meme that only shares the ticker isn't it, and neither are
// the many unverified "BTC" or "NEAR" tokens whose pools CoinGecko values far too high.
export async function solanaVersion(symbol) {
  const sym = normSymbol(symbol);
  if (!sym) return null;
  const jup = await searchTokens(sym);
  if (jup.failed) throw new Error("Jupiter's token list didn't answer."); // ask again later, don't remember a miss
  const same = jup.filter((t) => normSymbol(t.symbol) === sym);
  const top = await topCoinFor(sym, same.map((t) => ({ address: t.address, name: t.name, symbol: t.symbol, image: t.image, verified: t.jupVerified, liq: t.liquidity })));
  if (top) {
    if (!top.token) return null;
    const cgTok = await tokensMulti([top.token.address]).catch(() => null);
    const logo = cgTok?.data?.[0]?.attributes?.image_url;
    return { ...tokenOut(top.token), image: logo && !/missing/.test(logo) ? logo : top.token.image || null };
  }
  const best = jup
    .filter((t) => normSymbol(t.symbol) === sym && t.jupVerified && (t.liquidity || 0) >= 10_000)
    .sort((a, b) => (b.liquidity || 0) - (a.liquidity || 0))[0];
  if (!best) return null;
  // CoinGecko's logo when it has one (Jupiter's icon hosts aren't fetched by the card).
  const cg = await tokensMulti([best.address]).catch(() => null);
  const img = cg?.data?.[0]?.attributes?.image_url;
  return { address: best.address, name: best.name, symbol: best.symbol, image: img && !/missing/.test(img) ? img : null };
}

// Cheap check used to decide whether a base58 string on the page is a token mint.
export async function mintsThatAreTokens(addresses) {
  const found = {};
  for (let i = 0; i < addresses.length; i += 30) {
    const res = await tokensMulti(addresses.slice(i, i + 30));
    for (const t of res?.data || []) found[t.attributes.address] = { symbol: t.attributes.symbol, name: t.attributes.name, image: t.attributes.image_url && !/missing/.test(t.attributes.image_url) ? t.attributes.image_url : null };
  }
  return found;
}

// The full report behind the card. `focus` is a mint address when the user
// hovered an address, so that token is selected even if it isn't the most liquid.
export async function report({ symbol, focus, deep = true }) {
  let sym = normSymbol(symbol);
  // 1. Every pool whose base token has exactly this symbol, from two pages of search,
  // and every token Jupiter knows by this symbol (CoinGecko misses renamed tokens).
  // The second page only adds rarer pools and is often the slowest call, so it gets one
  // second after the first page has answered (Jupiter's list covers most tokens it would add).
  const page2 = (s, first) => {
    const p = searchPools(s, 2);
    p.catch(() => {});
    const late = first.then(() => new Promise((_, no) => setTimeout(() => no(new Error("Second page was slow.")), 1000)), () => p);
    return Promise.race([p, late]);
  };
  const searchAll = (s) => {
    const first = searchPools(s, 1);
    return Promise.all([Promise.allSettled([first, page2(s, first)]), searchTokens(s)]);
  };
  let found = null;

  if (focus) {
    // The ticker is the one set onchain; CoinGecko's can be out of date. Solana can be
    // slower to answer, so the search starts with CoinGecko's ticker and is redone only
    // if the onchain one turns out to differ.
    const chainP = onchainMeta([focus]).catch(() => ({}));
    const res = await tokensMulti([focus]);
    const t = res?.data?.[0]?.attributes;
    const cgSym = normSymbol(t?.symbol);
    const early = cgSym ? searchAll(cgSym) : null;
    early?.catch(() => {});
    const onchain = (await chainP)[focus];
    if (onchain?.exists === false || (!t && !onchain?.symbol)) return { kind: "address", query: focus, symbol: null, candidates: [], notToken: true };
    sym = normSymbol(onchain?.symbol || t.symbol);
    if (early && sym === cgSym) found = await early;
  }

  const [pages, jup] = found || (await searchAll(sym));
  if (pages.every((p) => p.status === "rejected")) throw pages[0].reason;
  // Tokens with exactly this ticker, plus the near misses the search turned up: a ticker
  // dressed up to look like this one, or another ticker under the same name. Near misses
  // join the lineup only if they share a name with one of the exact matches (below).
  const byToken = new Map(), nearBy = new Map();
  const slot = (symbol) => (normSymbol(symbol) === sym ? byToken : nearBy);
  for (const page of pages) {
    if (page.status !== "fulfilled" || !page.value) continue;
    const included = new Map((page.value.included || []).map((i) => [i.id, i]));
    for (const pool of page.value.data || []) {
      const tokenId = idOf(pool.relationships?.base_token);
      const tok = included.get(tokenId)?.attributes;
      if (!tok?.symbol) continue;
      const map = slot(tok.symbol);
      const c = map.get(tok.address) || { address: tok.address, name: tok.name, symbol: tok.symbol, image: tok.image_url, coingeckoId: tok.coingecko_coin_id, pools: [] };
      c.pools.push(poolSummary(pool));
      map.set(tok.address, c);
    }
  }
  for (const t of jup) {
    if (!t.symbol) continue;
    const map = slot(t.symbol);
    const c = byToken.get(t.address) || nearBy.get(t.address) || { address: t.address, name: t.name, symbol: t.symbol, image: t.image, pools: [] };
    Object.assign(c, { jupLiquidity: t.liquidity, jupHolders: t.holders, jupVerified: t.jupVerified, firstPoolAt: t.firstPoolAt });
    map.set(t.address, c);
  }
  if (focus && !byToken.has(focus)) byToken.set(focus, nearBy.get(focus) || { address: focus, pools: [] });
  for (const c of byToken.values()) c.match = "same";
  const exactNames = [...byToken.values()].map((c) => c.name).filter(Boolean);
  for (const c of nearBy.values()) {
    if (byToken.has(c.address) || !exactNames.some((n) => sameName(c.name, n))) continue;
    c.match = tickerLooksLike(c.symbol, sym) ? "lookalike" : "name";
    byToken.set(c.address, c);
  }

  // 2. Market data and launchpad graduation for all of them in one call.
  // Jupiter's figures for the ones its ticker search didn't return (see liquidityOf).
  let candidates = [...byToken.values()];
  const [multi, jupMore] = await Promise.all([
    tokensMulti(candidates.slice(0, 30).map((c) => c.address)),
    tokensByMint(candidates.slice(0, 30).filter((c) => c.jupLiquidity == null).map((c) => c.address)),
  ]);
  for (const t of jupMore) {
    const c = byToken.get(t.address);
    if (!c) continue;
    c.jupLiquidity = t.liquidity;
    c.jupHolders ??= t.holders;
    c.jupVerified ||= t.jupVerified;
    c.firstPoolAt ??= t.firstPoolAt;
  }
  const market = new Map((multi?.data || []).map((t) => [t.attributes.address, t.attributes]));
  // Each token's top pools, so a token only Jupiter found has its curve read too.
  for (const pool of (multi?.included || []).filter((i) => i.type === "pool")) {
    const c = byToken.get(addrOf(idOf(pool.relationships?.base_token)));
    if (c && !c.pools.some((q) => q.address === pool.attributes?.address)) c.pools.push(poolSummary(pool));
  }
  await readCurves(candidates.slice(0, 30));
  for (const c of candidates) {
    const m = market.get(c.address) || {};
    Object.assign(c, {
      name: c.name || m.name,
      symbol: c.symbol || m.symbol,
      image: c.image || m.image_url,
      coingeckoId: c.coingeckoId || m.coingecko_coin_id || null,
      cgListedSymbol: m.symbol || null,
      priceUsd: num(m.price_usd),
      marketCap: num(m.market_cap_usd),
      fdv: num(m.fdv_usd),
      liquidity: liquidityOf(c, m),
      volume24h: num(m.volume_usd?.h24),
      launchpadDetails: m.launchpad_details || null,
    });
  }

  // Keep the most liquid few (so a flood of dead copycats can't push the real one out)...
  // Exact tickers take their places first; near misses only fill what's left.
  candidates.sort((a, b) => (b.match === "same") - (a.match === "same") || (b.liquidity || 0) - (a.liquidity || 0));
  candidates = candidates.slice(0, MAX_CANDIDATES);
  if (focus && !candidates.some((c) => c.address === focus)) candidates[candidates.length - 1] = byToken.get(focus);

  // ...and check each against the chain: the onchain symbol and name are the truth.
  // A token whose onchain ticker isn't this one is dropped (CoinGecko had an old one).
  const chain = await onchainMeta(candidates.map((c) => c.address)).catch(() => ({}));
  candidates = candidates.filter((c) => {
    const m = chain[c.address];
    if (!m) return true; // couldn't read it: keep CoinGecko's word
    if (m.exists === false) return false; // not a mint at all
    if (!m.symbol) return true;
    // A near miss is checked again with its onchain ticker; an exact match must keep this one.
    if (c.match === "same" && normSymbol(m.symbol) !== sym && c.address !== focus) return false;
    if (c.match !== "same" && normSymbol(m.symbol) === sym) c.match = "same";
    else if (c.match === "lookalike" && !tickerLooksLike(m.symbol, sym)) c.match = "name";
    const cg = c.cgListedSymbol || c.symbol;
    if (cg && normSymbol(cg) !== normSymbol(m.symbol)) c.cgSymbol = cg;
    c.symbol = m.symbol;
    c.name = m.name || c.name;
    c.onchainChecked = true;
    return true;
  });
  // With the onchain names in, a near miss stays only if its name still matches an exact one.
  const names = candidates.filter((c) => c.match === "same").map((c) => c.name).filter(Boolean);
  candidates = candidates.filter((c) => c.match === "same" || c.address === focus || names.some((n) => sameName(c.name, n)));

  // 3. Who launched each one, where, and when. Paid plans look at every
  // candidate; the free Demo plan's 30 calls a minute only cover the focus token.
  const { lean } = await planInfo();
  // A $TICKER means a token with exactly that ticker: the most liquid of those (a near miss
  // can be the reference it's compared with, but isn't what the cashtag names).
  const selectedAddress = focus || (candidates.find((c) => c.match === "same") || candidates[0])?.address;
  const detailed = deep && !lean ? candidates : candidates.filter((c) => c.address === selectedAddress);
  await Promise.all(
    detailed.map(async (c) => {
      const [info, pools] = await Promise.allSettled([tokenInfo(c.address), tokenPools(c.address)]);
      if (info.status === "fulfilled" && info.value) applyInfo(c, info.value.data?.attributes || {});
      if (pools.status === "fulfilled" && pools.value) {
        for (const p of pools.value.data || []) if (!c.pools.some((q) => q.address === p.attributes.address)) c.pools.push(poolSummary(p));
      }
    })
  );

  // Pools found in step 3 may include a curve not read yet.
  await readCurves(detailed);
  for (const c of detailed) c.liquidity = liquidityOf(c, market.get(c.address) || {});

  for (const c of candidates) {
    finishCandidate(c);
    c.holders ??= c.jupHolders ?? null;
    c.launchedAt ??= c.firstPoolAt ?? null;
  }

  // Meteora's bonding curve is shared by many launchpads: name the one each came from.
  const onDbc = candidates.filter((c) => c.launchpad?.id === "meteora-dbc" && c.launchpad.how === "first pool" && c.pools[0]?.address);
  const dbc = await dbcLaunchpads(onDbc.map((c) => c.pools[0].address));
  for (const c of onDbc) {
    const l = dbc.get(c.pools[0].address);
    if (l) c.launchpad = l.direct ? { ...c.launchpad, name: l.launchpad, how: "curve settings", direct: true } : { id: l.launchpad.toLowerCase(), name: l.launchpad, how: "curve settings" };
  }

  // ...then show them in launch order: the first one is the original.
  candidates.sort((a, b) => (a.launchedAt ?? Infinity) - (b.launchedAt ?? Infinity));
  candidates.forEach((c, i) => (c.launchRank = c.launchedAt ? i + 1 : null));
  markDeployers(candidates);

  const report = {
    kind: focus ? "address" : "ticker",
    query: focus || sym,
    symbol: sym,
    candidates,
    mostLiquid: [...candidates].sort((a, b) => (b.liquidity || 0) - (a.liquidity || 0))[0]?.address || null,
    selected: selectedAddress,
    detailedAll: detailed.length === candidates.length,
  };
  for (const c of candidates) c.verdict = verdict(c, report);
  await addTags(candidates).catch(() => {}); // tags are extra: never fail the card over them
  return report;
}

// The money a seller can actually get out.
//  - A pool on a launchpad's bonding curve counts only its real reserve, read onchain
//    (curves.js): CoinGecko, and Jupiter for some curves, also count the unsold supply.
//  - Once off the curve, Jupiter's figure covers more pools than CoinGecko's.
// With a live curve that couldn't be read and nothing else, it's unknown, not made up.
const onCurveDex = (p) => !!LAUNCHPADS[p.dex];
function liquidityOf(c, m) {
  const curves = c.pools.filter(onCurveDex);
  const live = curves.filter((p) => p.curve?.open || (p.curve?.unreadable && !m.launchpad_details?.completed));
  const others = c.pools.filter((p) => !onCurveDex(p));
  if (!live.length) return c.jupLiquidity ?? (curves.length ? sumBy(others, "liquidity") : num(m.total_reserve_in_usd) ?? sumBy(others, "liquidity")) ?? null;
  if (live.some((p) => p.curve.unreadable) && !others.length) return null;
  return live.reduce((s, p) => s + (p.curve.usd || 0), 0) + (sumBy(others, "liquidity") || 0);
}

// Reads the bonding curves among these candidates' pools that haven't been read yet, and
// puts each one's real reserve on the pool (its liquidity too, so the main pool is right).
async function readCurves(cands) {
  const pools = cands.flatMap((c) => c.pools.filter((p) => onCurveDex(p) && !p.curve && (!p.base || p.base === c.address)));
  if (!pools.length) return;
  const got = await curveLiquidity(pools).catch(() => new Map());
  for (const p of pools) {
    p.curve = got.get(p.address) || { unreadable: true };
    if (!p.curve.unreadable) p.liquidity = p.curve.usd;
  }
}

function poolSummary(pool) {
  const a = pool.attributes;
  return {
    address: a.address,
    dex: addrOf(idOf(pool.relationships?.dex)),
    base: addrOf(idOf(pool.relationships?.base_token)),
    quoteMint: addrOf(idOf(pool.relationships?.quote_token)),
    quotePrice: num(a.quote_token_price_usd),
    createdAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
    liquidity: num(a.reserve_in_usd),
    priceChange: a.price_change_percentage || {},
    txns24h: a.transactions?.h24 || null,
  };
}

function applyInfo(c, a) {
  Object.assign(c, {
    image: c.image || a.image_url || a.image?.small,
    categories: a.categories || [],
    developer: a.developer_address || null,
    developerHoldingPct: num(a.developer_holding_percentage),
    holders: a.holders?.count ?? null,
    top10Pct: num(a.holders?.distribution_percentage?.top_10),
    mintAuthority: a.mint_authority ?? null, // "no" when renounced
    freezeAuthority: a.freeze_authority ?? null,
    honeypot: a.is_honeypot ?? null,
    gtScore: num(a.gt_score),
    verified: !!a.gt_verified,
    twitter: a.twitter_handle || null,
    telegram: a.telegram_handle || null,
    websites: a.websites || [],
    launchpadDetails: c.launchpadDetails || a.launchpad_details || null,
    infoLoaded: true,
  });
}

// CoinGecko returns an empty launchpad record for tokens that never had a bonding
// curve (tokenized stocks, for example); only a filled-in one counts.
const hasCurve = (lp) => !!lp && (lp.completed === true || lp.graduation_percentage != null || !!lp.completed_at);

function finishCandidate(c) {
  // A curve pool made in the same second as another pool came first (it is the launch).
  c.pools.sort((a, b) => (a.createdAt ?? Infinity) - (b.createdAt ?? Infinity) || (LAUNCHPADS[b.dex] ? 1 : 0) - (LAUNCHPADS[a.dex] ? 1 : 0));
  const first = c.pools[0];
  c.launchedAt = first?.createdAt ?? null;
  c.launchpad = detectLaunchpad(c, first);
  c.firstDex = first ? dexName(first.dex) : null;

  const lp = c.launchpadDetails;
  if (hasCurve(lp)) {
    const completedAt = lp.completed_at ? Date.parse(lp.completed_at) : null;
    const dest = lp.migrated_destination_pool_address && c.pools.find((p) => p.address === lp.migrated_destination_pool_address);
    c.graduation = {
      completed: !!lp.completed,
      percent: num(lp.graduation_percentage),
      completedAt,
      // Only time it when the bonding-curve pool itself is known; otherwise the
      // earliest pool seen may be the one created at graduation.
      tookMs: completedAt && c.launchedAt && LAUNCHPADS[first?.dex] ? Math.max(0, completedAt - c.launchedAt) : null,
      movedTo: dest ? dexName(dest.dex) : null,
    };
  }

  const main = [...c.pools].sort((a, b) => (b.liquidity || 0) - (a.liquidity || 0))[0];
  c.mainPool = main ? { address: main.address, dex: dexName(main.dex) } : null;
  c.priceChange = main?.priceChange || {};
  c.txns24h = main?.txns24h || null;
}

function detectLaunchpad(c, firstPool) {
  for (const cat of c.categories || []) {
    for (const [re, id, name] of CATEGORY_LAUNCHPADS) if (re.test(cat)) return { id, name, how: "category" };
  }
  if (firstPool && LAUNCHPADS[firstPool.dex]) return { id: firstPool.dex, name: LAUNCHPADS[firstPool.dex], how: "first pool" };
  for (const [re, id] of SUFFIX_LAUNCHPADS) if (re.test(c.address)) return { id, name: LAUNCHPADS[id], how: "address" };
  if (hasCurve(c.launchpadDetails)) return { id: "launchpad", name: "a launchpad", how: "bonding curve" };
  return null;
}

function markDeployers(candidates) {
  const byDev = new Map();
  for (const c of candidates) if (c.developer) byDev.set(c.developer, [...(byDev.get(c.developer) || []), c.address]);
  for (const c of candidates) c.sameDeployerCount = c.developer ? byDev.get(c.developer).length - 1 : 0;
}

// One honest line about where this token stands among tokens with its ticker.
// A copy has the same ticker (or one dressed up to look like it) AND the same name as the
// original or the most liquid one. A token that shares only one of the two is "similar":
// probably another project, not an imitation.
function verdict(c, r) {
  const n = r.candidates.length;
  const near = r.candidates.some((x) => x.match && x.match !== "same");
  const what = near ? "with this ticker or name" : "with this ticker";
  if (n === 1) return { tag: "only", text: `The only Solana token found with this ticker.` };
  const isMostLiquid = c.address === r.mostLiquid;
  if (c.launchRank === 1) {
    return isMostLiquid
      ? { tag: "original", text: `First of ${n} tokens ${what}, and the most liquid.` }
      : { tag: "first", text: `First of ${n} tokens ${what}, but another one has more liquidity now.` };
  }
  if (isMostLiquid && c.coingeckoId) {
    return { tag: "main", text: `Not the first ${n > 2 ? `of ${n}` : ""} tokens ${what}, but it's the most liquid and listed on CoinGecko.`.replace("  ", " ") };
  }
  if (isMostLiquid) return { tag: "main", text: `Not the first ${what}, but the most liquid of ${n}.` };

  // Compared with the original and with the most liquid one, whichever it resembles most.
  const refs = r.candidates.filter((x) => x.address !== c.address && (x.launchRank === 1 || x.address === r.mostLiquid));
  const at = c.launchRank ? `Launched #${c.launchRank} of ${n}` : `One of ${n}`;
  const rel = (ref) => {
    const name = sameName(c.name, ref.name);
    const ticker = normSymbol(c.symbol) === normSymbol(ref.symbol) ? "same" : tickerLooksLike(c.symbol, ref.symbol) ? "lookalike" : "other";
    return { ref, name, ticker, score: (name ? 2 : 0) + (ticker !== "other" ? 1 : 0) };
  };
  const best = refs.map(rel).sort((a, b) => b.score - a.score)[0];
  if (!best) return { tag: "similar", text: `${at} ${what}.` };
  const { ref, name, ticker } = best;
  const refSym = `$${normSymbol(ref.symbol)}`;
  if (name && ticker === "lookalike") return { tag: "copycat", text: `Same name as ${ref.name}, with a ticker made to look like ${refSym}. Likely a copycat.` };
  if (name && ticker === "same") return { tag: "copycat", text: `Same name and ticker as ${ref.name}. ${at}, after the original. Likely a copycat.` };
  if (name) return { tag: "similar", text: `Same name as ${ref.name}, but its own ticker ($${normSymbol(c.symbol)}). Probably a different project.` };
  if (ticker === "lookalike") return { tag: "similar", text: `Its ticker looks like ${refSym}, but the name is different. Probably a different project.` };
  return { tag: "similar", text: `Same ticker as ${ref.name || refSym}, but a different name. ${at}: probably a different project, not a copy.` };
}

const sumBy = (arr, k) => arr.reduce((s, x) => s + (x[k] || 0), 0) || null;
