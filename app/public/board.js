// The three live columns: Trending (CoinGecko's trending pools on Solana), New launches
// (the extension's own feed: launchpad pools from CoinGecko's megafilter plus StonkFun,
// with each Meteora launch's real launchpad named) and Movers (24h gainers, losers and
// volume among pools with real liquidity). Clicking a row opens the token above.
import { cg } from "./mintsight/bg/coingecko.js";
import { launches } from "./mintsight/bg/launches.js";
import { LAUNCHPADS, dexName } from "./mintsight/bg/analyze.js";
import { $, el, num, usd, pct, tone, ago, logo, launchpadChip, SOL_MINT, tick } from "./ui.js";

const STABLE = new Set([SOL_MINT, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
// Tickers of well-known tokens: any other mint using one is a copy (the real ones are in STABLE).
const FAKE_TICKER = /^\$?(USDT|USDC|SOL|WSOL|USD1|PYUSD)$/i;
const addrOf = (id) => String(id || "").replace(/^solana_/, "");
const imageOf = (u) => (typeof u === "string" && u.startsWith("https://") && !/missing/.test(u) ? u : null);

// CoinGecko pools -> one row per base token (its first, most relevant pool).
function poolRows(res) {
  const inc = new Map((res?.included || []).map((i) => [i.id, i.attributes]));
  const rows = [], seen = new Set();
  for (const p of res?.data || []) {
    const a = p.attributes || {};
    const tokId = p.relationships?.base_token?.data?.id;
    const mint = addrOf(tokId);
    if (!mint || seen.has(mint) || STABLE.has(mint)) continue;
    seen.add(mint);
    const t = inc.get(tokId) || {};
    const dex = p.relationships?.dex?.data?.id || null;
    rows.push({
      mint, pool: a.address,
      symbol: t.symbol || String(a.name || "").split(" / ")[0] || "?",
      name: t.name || null,
      image: imageOf(t.image_url),
      launchpad: LAUNCHPADS[dex] ? { id: dex, name: LAUNCHPADS[dex] } : null,
      dex: dex ? dexName(dex) : null,
      createdAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
      marketCap: num(a.market_cap_usd) ?? num(a.fdv_usd),
      price: num(a.base_token_price_usd),
      change: { "5m": num(a.price_change_percentage?.m5), "1h": num(a.price_change_percentage?.h1), "6h": num(a.price_change_percentage?.h6), "24h": num(a.price_change_percentage?.h24) },
      volume: num(a.volume_usd?.h24),
      liquidity: num(a.reserve_in_usd),
    });
  }
  return rows;
}

let selected = null, onPick = () => {};
export function setSelected(mint) {
  selected = mint;
  for (const b of document.querySelectorAll(".rows .row")) b.classList.toggle("on", b.dataset.mint === mint);
}

// One row: logo, ticker and launchpad, name and age, then two figures on the right.
function row(t, right) {
  const b = el("button", { type: "button", className: `row${t.mint === selected ? " on" : ""}`, dataset: { mint: t.mint },
    onclick: (e) => {
      // With a token open the lists share one rail: keep this row's list in front.
      const r = document.getElementById(`rl-${e.currentTarget.closest(".col")?.dataset.rail}`);
      if (r) r.checked = true;
      onPick(t.mint, { symbol: t.symbol, name: t.name, image: t.image, launchpad: t.launchpad });
    } },
  logo(t.image, t.symbol),
  el("span", { className: "main" },
    el("span", { className: "l1" }, el("b", { textContent: tick(t.symbol) }), launchpadChip(t.launchpad)),
    el("span", { className: "l2" }, t.name ? el("span", { className: "nm", textContent: t.name }) : null,
      t.createdAt ? el("span", { className: "age", dataset: { at: String(t.createdAt) }, textContent: ago(t.createdAt) }) : null)),
  el("span", { className: "fig" }, ...right));
  return el("li", {}, b);
}
const empty = (text) => el("li", { className: "note", textContent: text });

// ---- Trending ------------------------------------------------------------------------
let trendWindow = "1h";
async function loadTrending() {
  const list = $("trending");
  if (!list.children.length) list.replaceChildren(empty("Loading…"));
  try {
    const res = await cg("/networks/solana/trending_pools", { duration: trendWindow, include: "base_token,dex", page: 1 }, 60_000);
    const rows = poolRows(res).slice(0, 20);
    list.replaceChildren(...(rows.length ? rows.map((t) => row(t, [
      el("b", { textContent: usd(t.marketCap) }),
      el("span", { className: `chg ${tone(t.change[trendWindow])}`, textContent: pct(t.change[trendWindow]) }),
    ])) : [empty("Nothing trending right now.")]));
  } catch (e) {
    list.replaceChildren(empty(e?.message || "Couldn't load trending tokens."));
  }
}

// ---- New launches ----------------------------------------------------------------------
let known = new Set();
async function loadLaunches() {
  const list = $("launches");
  if (!list.children.length) list.replaceChildren(empty("Loading…"));
  try {
    const r = await launches();
    const rows = r.list.slice(0, 30);
    const first = !known.size;
    list.replaceChildren(...(rows.length ? rows.map((t) => {
      const lp = t.launchpad ? { id: t.launchpadId || t.dex, name: t.launchpad } : null;
      const li = row({ ...t, launchpad: lp }, [
        el("b", { textContent: usd(t.marketCap) }),
        t.graduated ? el("span", { className: "chg up", textContent: "Graduated" })
          : t.progress != null ? el("span", { className: "curve", title: `${Math.round(t.progress)}% of its bonding curve sold` }, el("i", { style: `width:${Math.max(3, Math.min(100, t.progress))}%` }))
          : el("span", { className: "chg", textContent: t.buys != null ? `${t.buys} buy${t.buys === 1 ? "" : "s"}` : "" }),
      ]);
      if (!first && !known.has(t.mint)) li.classList.add("fresh");
      return li;
    }) : [empty("No launches in the last minutes.")]));
    known = new Set(rows.map((t) => t.mint));
    // How fast tokens are launching, from the times on this list.
    const times = rows.map((t) => t.createdAt).filter(Boolean).sort((a, b) => a - b);
    const mins = times.length > 1 ? (times.at(-1) - times[0]) / 60_000 : 0;
    $("launchRate").textContent = mins > 0 ? `≈ ${((times.length - 1) / mins).toFixed(1)} a minute` : "";
    if (r.partial) $("launchRate").textContent = "StonkFun only: CoinGecko is busy";
  } catch (e) {
    // CoinGecko sometimes times out for a moment: keep the list and try again shortly.
    if (known.size) $("launchRate").textContent = "Couldn't refresh, retrying…";
    else list.replaceChildren(empty(`${e?.message || "Couldn't load new launches."} Retrying…`));
    clearTimeout(retry);
    retry = setTimeout(loadLaunches, 6000);
  }
}
let retry = null;

// ---- Movers ----------------------------------------------------------------------------
let moverKind = "gainers";
const SORTS = { gainers: "h24_price_change_percentage_desc", losers: "h24_price_change_percentage_asc", volume: "h24_volume_usd_desc" };
async function loadMovers() {
  const list = $("movers");
  if (!list.children.length) list.replaceChildren(empty("Loading…"));
  try {
    const page = (n) => cg("/pools/megafilter", {
      networks: "solana", sort: SORTS[moverKind], reserve_in_usd_min: 50_000, h24_volume_usd_min: 50_000, include: "base_token", page: n,
    }, 120_000);
    // Up to five pages of 20: young pools are left out below, and most top gainers are young.
    const pages = (await Promise.all([1, 2, 3, 4, 5].map((n) => (n === 1 ? page(n) : page(n).catch(() => null))))).filter(Boolean);
    const all = poolRows({ data: pages.flatMap((x) => x.data || []), included: pages.flatMap((x) => x.included || []) });
    // A 24h change means nothing for a pool younger than a day (its first price is the
    // launch price), and copies of well-known tokens post absurd figures: both are left out.
    const dayOld = (t) => moverKind === "volume" || !t.createdAt || Date.now() - t.createdAt > 24 * 3_600_000;
    const rows = all.filter((t) => !FAKE_TICKER.test(t.symbol) && dayOld(t) && Math.abs(t.change["24h"] ?? 0) < 100_000).slice(0, 20);
    list.replaceChildren(...(rows.length ? rows.map((t) => row(t, moverKind === "volume"
      ? [el("b", { textContent: usd(t.volume) }), el("span", { className: `chg ${tone(t.change["24h"])}`, textContent: pct(t.change["24h"]) })]
      : [el("b", { textContent: usd(t.marketCap) }), el("span", { className: `chg ${tone(t.change["24h"])}`, textContent: pct(t.change["24h"]) })])) : [empty("No movers right now.")]));
  } catch (e) {
    list.replaceChildren(empty(e?.message || "Couldn't load movers."));
  }
}

function tabs(id, onChange) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    for (const x of $(id).querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
    onChange(b.dataset.v);
  });
}

// Lists refresh while the page is in front: launches every 20 seconds (CoinGecko updates
// them every 30), trending every minute, movers every two. Ages tick every second.
export function startBoard(pick) {
  onPick = pick;
  tabs("trendTabs", (v) => { trendWindow = v; $("trending").replaceChildren(); loadTrending(); });
  tabs("moverTabs", (v) => { moverKind = v; $("movers").replaceChildren(); loadMovers(); });
  const every = [[loadLaunches, 20_000], [loadTrending, 60_000], [loadMovers, 120_000]];
  const timers = [];
  const run = () => { for (const [f] of every) f(); timers.push(...every.map(([f, ms]) => setInterval(f, ms))); };
  const stop = () => { timers.splice(0).forEach(clearInterval); };
  document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); else { stop(); run(); } });
  run();
  setInterval(() => { for (const a of document.querySelectorAll(".rows .age")) a.textContent = ago(Number(a.dataset.at)); }, 1000);
}
