// The token panel at the top: what the Mintsight card shows on X, on the web. Market
// figures and the chart from CoinGecko; Mintsight's report (which token with this ticker
// came first, where it launched, copies) from the extension's own analyze.js; safety from
// the mint on Solana and RugCheck. Each part fills in as it arrives.
import { tokensMulti, poolOhlcv } from "./mintsight/bg/coingecko.js";
import { report } from "./mintsight/bg/analyze.js";
import { mintCheck } from "./mintsight/bg/solana.js";
import { rugReport } from "./mintsight/bg/rugcheck.js";
import { siteAge, siteAgeText } from "./mintsight/bg/siteage.js";
import { $, el, num, usd, pct, tone, ago, logo, launchpadChip, short, copy, amount, tick } from "./ui.js";
import { mountTrade } from "./trade.js";
import { setSelected } from "./board.js";

let seq = 0;
let onPick = () => {};
export const setPicker = (f) => { onPick = f; };

// The verdict's word and its colour, as on the card: mint = first, blue = most liquid,
// amber = a likely copy.
const VERDICT = {
  only: ["Only one", "green"], original: ["Original", "green"], first: ["First", "green"], main: ["Most liquid", "blue"],
  copycat: ["Likely copy", "amber"], similar: ["Different project", "muted"],
};
const HOME_TITLE = document.title;
// The info card's tab, kept from one token to the next.
let infoTab = "overview";

function stat(label, value) { return el("div", { className: "stat" }, el("b", { textContent: value }), el("span", { textContent: label })); }

function icon(d) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

// Back to the three lists: the page closes, the address leaves the URL.
export function closeToken() {
  seq++;
  const box = $("detail");
  box.classList.remove("open");
  box.replaceChildren();
  history.replaceState(null, "", location.pathname + location.search);
  document.title = HOME_TITLE;
  setSelected(null);
}

export async function showToken(mint, hint = {}) {
  const my = ++seq;
  const live = () => my === seq;
  const box = $("detail");
  box.classList.add("open");
  const sym = String(hint.symbol || "").replace(/^\$/, "");
  const t = { mint, symbol: sym, name: hint.name, image: hint.image, launchpad: hint.launchpad };

  // Skeleton with what the row already knew. Top: who it is and the verdict. Then the
  // market (figures and chart) with the trade box beside it. Last, one card with tabs, as
  // on the hover card: Overview (launch facts), Copies (same ticker) and Safety.
  const head = el("div", { className: "hid" });
  const verdict = el("div", { className: "verdict" }, el("p", { className: "wait", textContent: "Checking which token with this ticker came first…" }));
  const linkRow = el("div", { className: "links" });
  const hero = el("section", { className: "hero card", "aria-label": "Token" }, head, verdict, linkRow);
  const stats = el("div", { className: "stats" }, el("p", { className: "wait", textContent: "Loading market data…" }));
  const chart = el("div", { className: "chart" });
  const market = el("section", { className: "market card", "aria-label": "Market" }, stats, chart);
  const trade = el("section", { className: "trade card", "aria-label": "Trade" });
  const info = infoCard();
  box.replaceChildren(el("div", { className: "tp" }, hero, trade, market, info.card));
  const drawHead = () => {
    head.replaceChildren(...[
      logo(t.image, t.symbol, "logo big"),
      el("div", { className: "who" },
        el("div", { className: "l1" }, el("h1", { textContent: t.symbol ? tick(t.symbol) : short(mint) }), launchpadChip(t.launchpad)),
        el("div", { className: "l2" }, t.name ? el("span", { className: "nm", textContent: t.name }) : null,
          el("button", { type: "button", className: "addr", title: "Copy the token address", textContent: short(mint), onclick: (e) => copy(mint, e.currentTarget) }),
          t.launchedAt ? el("span", { className: "age", textContent: `launched ${ago(t.launchedAt)} ago` }) : null)),
      t.priceUsd != null ? el("div", { className: "px" }, el("b", { textContent: usd(t.priceUsd, { price: true }) }),
        t.change24 != null ? el("span", { className: `chg ${tone(t.change24)}`, textContent: `${pct(t.change24)} in 24h` }) : null) : null,
      el("button", { type: "button", className: "close", title: "Close", "aria-label": "Close this token and go back to the lists", onclick: closeToken },
        icon("M6 6l12 12M18 6 6 18"))].filter(Boolean)); // no price yet: nothing, not "null"
    linkRow.replaceChildren(...links(t));
  };
  drawHead();
  mountTrade(trade, t);
  window.scrollTo({ top: 0, behavior: "smooth" });

  // 1. Market figures and the main pool (fast).
  let pool = null;
  tokensMulti([mint]).then((res) => {
    if (!live()) return;
    const a = res?.data?.[0]?.attributes;
    if (!a) { stats.replaceChildren(el("p", { className: "muted", textContent: "CoinGecko has no market data for this token yet." })); chart.replaceChildren(); return; }
    Object.assign(t, { symbol: t.symbol || a.symbol, name: t.name || a.name, image: t.image || (a.image_url && !/missing/.test(a.image_url) ? a.image_url : null), decimals: a.decimals, priceUsd: num(a.price_usd) });
    const pools = (res.included || []).filter((i) => i.type === "pool").map((p) => p.attributes)
      .sort((x, y) => (num(y.reserve_in_usd) || 0) - (num(x.reserve_in_usd) || 0));
    const p = pools[0] || {};
    pool = p.address || null;
    const ch = p.price_change_percentage || {};
    t.change24 = num(ch.h24);
    stats.replaceChildren(
      stat("Market cap", usd(num(a.market_cap_usd) ?? num(a.fdv_usd))),
      stat("Liquidity", usd(num(a.total_reserve_in_usd))),
      stat("Volume 24h", usd(num(a.volume_usd?.h24))),
      el("div", { className: "chgs" }, ...[["5m", ch.m5], ["1h", ch.h1], ["6h", ch.h6], ["24h", ch.h24]].map(([k, v]) =>
        el("span", { className: `chg ${tone(num(v))}` }, el("i", { textContent: k }), pct(num(v))))));
    drawHead();
    mountTrade(trade, t);
    if (pool) drawChart(chart, pool, "1D", live); else chart.replaceChildren(el("p", { className: "muted", textContent: "No pool to chart yet." }));
  }).catch((e) => { if (live()) stats.replaceChildren(el("p", { className: "muted", textContent: e?.message || "Couldn't load market data." })); });

  // 2. The mint on Solana and RugCheck, for the safety list.
  const c = { address: mint };
  const redrawSafety = () => { if (live()) drawSafety(info, c); };
  Promise.allSettled([
    mintCheck(mint).then((m) => { c.onchain = m?.isMint ? m : null; redrawSafety(); }),
    rugReport(mint).then((r) => { c.rug = r || null; redrawSafety(); }),
  ]).then(() => { c.safetyDone = true; redrawSafety(); });

  // 3. Mintsight's report: the lineup of tokens with this ticker, where this one launched.
  report({ symbol: sym || undefined, focus: mint }).then((r) => {
    if (!live()) return;
    const fail = (text) => { verdict.replaceChildren(el("p", { className: "muted", textContent: text })); info.panels.overview.replaceChildren(el("p", { className: "muted", textContent: text })); info.panels.copies.replaceChildren(el("p", { className: "muted", textContent: text })); };
    if (r?.notToken) { fail("That address isn't a Solana token."); return; }
    const me = r.candidates.find((x) => x.address === mint);
    if (!me) { fail("Mintsight couldn't find this token's launch."); return; }
    Object.assign(c, me, { onchain: c.onchain, rug: c.rug, safetyDone: c.safetyDone });
    Object.assign(t, { symbol: me.symbol || t.symbol, name: me.name || t.name, image: t.image || me.image, launchpad: me.launchpad || t.launchpad, launchedAt: me.launchedAt, twitter: me.twitter, telegram: me.telegram, websites: me.websites });
    drawHead();
    drawVerdict(verdict, info, me, r, hero);
    drawLineup(info, r, mint);
    redrawSafety();
    // When the token's website was registered (RDAP through Mintsight's proxy).
    siteAge(me.websites || []).then((s) => { const line = siteAgeText(s); if (line) { c.site = { ...s, line }; redrawSafety(); } }, () => {});
  }).catch((e) => {
    if (!live()) return;
    const text = e?.message || "Mintsight's report couldn't load.";
    verdict.replaceChildren(el("p", { className: "muted", textContent: text }));
    for (const k of ["overview", "copies"]) info.panels[k].replaceChildren(el("p", { className: "muted", textContent: text }));
  });
}

function links(t) {
  const out = [];
  const a = (text, href, title) => el("a", { href, target: "_blank", rel: "noopener", textContent: text, title: title || text });
  out.push(a("Posts on X", `https://x.com/search?q=${encodeURIComponent(t.mint)}&f=live`, "What people on X say about this token"));
  const x = String(t.twitter || "").replace(/^@/, "");
  if (/^[A-Za-z0-9_]{1,15}$/.test(x)) out.push(a(`@${x}`, `https://x.com/${x}`));
  const tg = String(t.telegram || "").replace(/^@/, "").replace(/^(https?:\/\/)?(t\.me|telegram\.me)\//i, "");
  if (/^[A-Za-z0-9_]{4,32}$/.test(tg)) out.push(a("Telegram", `https://t.me/${tg}`));
  const site = (t.websites || []).map((u) => { try { return new URL(u); } catch { return null; } }).find((u) => u && /^https?:$/.test(u.protocol));
  if (site) out.push(a(site.hostname.replace(/^www\./, ""), site.href));
  out.push(a("Solscan", `https://solscan.io/token/${t.mint}`));
  for (const p of globalThis.MS_tradeLinks?.({}, { mint: t.mint, launchpad: t.launchpad?.id }) || []) if (p.id !== "jupiter") out.push(a(p.name, p.url, `Open on ${p.name}`));
  return out;
}

// One card with three tabs (Overview, Copies, Safety) instead of three stacked cards.
const TABS = [["overview", "Overview"], ["copies", "Copies"], ["safety", "Safety"]];
function infoCard() {
  const tabs = {}, counts = {}, panels = {};
  const show = (key) => {
    infoTab = key;
    for (const [k] of TABS) { tabs[k].setAttribute("aria-selected", String(k === key)); tabs[k].tabIndex = k === key ? 0 : -1; panels[k].hidden = k !== key; }
  };
  const list = el("div", { className: "itabs", role: "tablist", "aria-label": "About this token" }, ...TABS.map(([k, label], i) => {
    counts[k] = el("span", { className: "count" });
    tabs[k] = el("button", { type: "button", role: "tab", id: `tab-${k}`, "aria-controls": `panel-${k}`, onclick: () => show(k),
      onkeydown: (e) => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        const next = TABS[(i + step + TABS.length) % TABS.length][0];
        show(next); tabs[next].focus();
      } }, label, counts[k]);
    return tabs[k];
  }));
  panels.overview = el("div", {}, el("p", { className: "wait", textContent: "Mintsight is reading where this token launched…" }));
  panels.copies = el("div", {}, el("p", { className: "wait", textContent: "Looking for other tokens with this ticker…" }));
  panels.safety = el("div", {}, el("p", { className: "wait", textContent: "Checking the mint on Solana…" }));
  for (const [k] of TABS) Object.assign(panels[k], { className: `ipanel ${k}`, id: `panel-${k}` }), panels[k].setAttribute("role", "tabpanel"), panels[k].setAttribute("aria-labelledby", `tab-${k}`);
  const card = el("section", { className: "info card", "aria-label": "About this token" }, list, ...TABS.map(([k]) => panels[k]));
  show(infoTab);
  return { card, panels, counts };
}

function drawVerdict(box, info, c, r, hero) {
  const [word, color] = VERDICT[c.verdict?.tag] || ["", "muted"];
  if (color !== "muted") hero.dataset.tone = color; else delete hero.dataset.tone;
  const lines = [];
  if (c.launchpad?.name) lines.push(`Launched on ${c.launchpad.name}${c.launchedAt ? `, ${ago(c.launchedAt)} ago` : ""}.`);
  else if (c.launchedAt) lines.push(`First pool ${ago(c.launchedAt)} ago${c.firstDex ? ` on ${c.firstDex}` : ""}.`);
  const g = c.graduation;
  if (g?.completed) lines.push(`Finished its bonding curve${g.tookMs ? ` in ${ago(Date.now() - g.tookMs)}` : ""}${g.movedTo ? `, now trading on ${g.movedTo}` : ""}.`);
  else if (g?.percent != null) lines.push(`${Math.round(g.percent)}% of its bonding curve sold.`);
  // Chainabuse (TRM Labs) keeps scam reports people submit about addresses: only a link, nothing is asked of it.
  if (c.developer) lines.push([`Deployed by ${short(c.developer)}${c.sameDeployerCount ? `, who also launched ${c.sameDeployerCount} other token${c.sameDeployerCount > 1 ? "s" : ""} with this ticker` : ""}. `,
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(c.developer) ? el("a", { className: "quiet", href: `https://chainabuse.com/address/${c.developer}`, target: "_blank", rel: "noopener noreferrer", textContent: "Check on Chainabuse" }) : null]);
  if (c.holders != null) lines.push(`${amount(c.holders)} holders${c.top10Pct != null ? `; the top 10 hold ${c.top10Pct.toFixed(0)}%` : ""}.`);
  box.replaceChildren(...[
    word ? el("b", { className: "vword", textContent: word }) : null,
    c.verdict?.text ? el("span", { className: "vline", textContent: c.verdict.text }) : null].filter(Boolean));
  info.panels.overview.replaceChildren(...[
    lines.length ? el("ul", { className: "facts" }, ...lines.map((x) => el("li", {}, x))) : el("p", { className: "muted", textContent: "No launch details for this token." }),
    r.candidates.length > 1 ? el("p", { className: "muted small", textContent: `Compared with ${r.candidates.length - 1} other token${r.candidates.length > 2 ? "s" : ""} with this ticker or name, from CoinGecko and Solana data.` }) : null].filter(Boolean));
}

function drawLineup(info, r, mint) {
  const box = info.panels.copies;
  const others = r.candidates.filter((x) => x.address !== mint);
  info.counts.copies.textContent = others.length ? String(others.length) : "";
  if (!others.length) { box.replaceChildren(el("p", { className: "muted", textContent: "No other Solana token uses this ticker." })); return; }
  box.replaceChildren(el("p", { className: "muted small lhead", textContent: `${r.candidates.length} tokens with this ticker or name, in launch order` }),
    el("ol", { className: "mini" }, ...r.candidates.map((x) => {
      const [word, color] = VERDICT[x.verdict?.tag] || ["", "muted"];
      return el("li", {}, el("button", { type: "button", className: x.address === mint ? "on" : "", disabled: x.address === mint,
        onclick: () => onPick(x.address, { symbol: x.symbol, name: x.name, image: x.image, launchpad: x.launchpad }) },
      el("span", { className: "rk", textContent: x.launchRank ? `#${x.launchRank}` : "–" }),
      logo(x.image, x.symbol),
      el("span", { className: "nm" }, el("b", { textContent: tick(x.symbol) }), " ", x.name || ""),
      el("span", { className: "liq", textContent: usd(x.liquidity) }),
      word ? el("span", { className: `badge ${color}`, textContent: word }) : null));
    })));
}

// The card's safety checks (content.js safetyChecks), from the mint on Solana, CoinGecko's
// token info (in the report) and RugCheck.
function checks(c) {
  const onchain = c.onchain, rug = c.rug;
  const out = [];
  const add = (level, text) => out.push({ level, text });
  if (rug?.rugged) add("bad", "RugCheck marks this token as rugged: its liquidity was pulled.");
  const mintAuth = onchain ? onchain.mintAuthority : c.mintAuthority === "no" ? null : c.mintAuthority;
  const freezeAuth = onchain ? onchain.freezeAuthority : c.freezeAuthority === "no" ? null : c.freezeAuthority;
  const issued = c.tags?.some((x) => ["stablecoin", "stock", "etf", "commodity"].includes(x.type));
  if (onchain || c.mintAuthority != null) add(!mintAuth ? "ok" : issued ? "warn" : "bad", !mintAuth ? "No one can mint more tokens." : issued ? "The issuer can mint more tokens, as expected for this kind of token." : "Someone can still mint more tokens.");
  if (onchain || c.freezeAuthority != null) add(!freezeAuth ? "ok" : issued ? "warn" : "bad", !freezeAuth ? "No one can freeze holders' tokens." : issued ? "The issuer can freeze holders' tokens, as expected for this kind of token." : "Someone can freeze holders' tokens.");
  for (const w of onchain?.warnings || []) add("bad", w);
  if (c.honeypot === true || c.honeypot === "yes") add("bad", "Flagged as a honeypot: you may not be able to sell.");
  if (c.top10Pct > 50) add("warn", `The top 10 holders own ${c.top10Pct.toFixed(0)}% of the supply.`);
  if (c.developerHoldingPct > 10) add("warn", `The deployer still holds ${c.developerHoldingPct.toFixed(0)}% of the supply.`);
  if (rug) {
    const young = !c.launchedAt || Date.now() - c.launchedAt < 30 * 86_400_000;
    if (rug.lpLockedPct != null && (young || rug.lpLockedPct >= 95)) {
      if (rug.lpLockedPct >= 95) add("ok", `${rug.lpLockedPct.toFixed(0)}% of its liquidity is locked or burned.`);
      else add(rug.lpLockedPct < 50 ? "bad" : "warn", `Only ${rug.lpLockedPct.toFixed(0)}% of its liquidity is locked; the rest can be pulled.`);
    }
    const big = rug.topHolder;
    if (big && (big.pct >= 30 || (young && big.pct >= 10))) {
      add(big.pct >= 30 ? "bad" : "warn", `${young ? "One wallet" : "One wallet (maybe an exchange or the team)"} holds ${big.pct.toFixed(0)}% of the supply. If it sells, the price can fall hard.`);
    }
    if (rug.insiderHolders) add("warn", `${rug.insiderHolders} of the top 20 holders are flagged by RugCheck as insiders.`);
    else if (young && rug.insiders) add("warn", `RugCheck links ${rug.insiders} holder wallet${rug.insiders > 1 ? "s" : ""} to each other as insiders.`);
    if (rug.metadataMutable) add("warn", "The creator can still change the token's name and image.");
    if (rug.transferFeePct > 0) add("bad", `Every transfer pays a ${rug.transferFeePct}% fee.`);
    if (rug.risks.some((x) => /creator.*rug/i.test(x.name))) add("bad", "RugCheck says this token's creator has rugged tokens before.");
    const covered = /holder concentration|single holder|creator.*rug|mutable metadata|freeze authority|mint authority|transfer fee/i;
    for (const x of rug.risks) if (!covered.test(x.name)) add(x.level === "danger" ? "bad" : "warn", `${x.name}${x.value ? ` (${x.value})` : ""}: ${x.description}`);
  }
  if (c.site?.line) add(c.site.line.level, c.site.line.text);
  const rank = { bad: 0, warn: 1, ok: 2, info: 3 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

function drawSafety(info, c) {
  const box = info.panels.safety;
  const list = checks(c);
  if (!list.some((x) => x.level !== "info")) {
    info.counts.safety.textContent = "";
    box.replaceChildren(el("p", { className: c.safetyDone ? "muted" : "wait", textContent: c.safetyDone ? "No safety data for this token." : "Checking the mint on Solana…" }));
    return;
  }
  const risks = list.filter((x) => x.level === "bad" || x.level === "warn").length, bad = list.some((x) => x.level === "bad");
  const passed = list.filter((x) => x.level === "ok").length;
  info.counts.safety.textContent = risks ? String(risks) : "✓";
  info.counts.safety.className = `count ${risks ? (bad ? "bad" : "warn") : "ok"}`;
  box.replaceChildren(
    el("div", { className: "shead" }, el("b", { className: risks ? (bad ? "bad" : "warn") : "ok", textContent: risks ? `${risks} risk${risks > 1 ? "s" : ""}` : "Looks clean" }),
      el("span", { textContent: `${passed} check${passed === 1 ? "" : "s"} passed` })),
    el("ul", { className: "checks" }, ...list.map((x) => el("li", { className: x.level, textContent: x.text }))),
    el("p", { className: "muted small" }, c.rug ? el("a", { href: c.rug.url, target: "_blank", rel: "noopener", textContent: "Full report on RugCheck" }) : "Checked on Solana",
      c.site?.status === "ok" ? " · Site age from RDAP" : ""));
}

// ---- chart -----------------------------------------------------------------------------
const RANGES = { "1H": ["minute", 1, 60], "1D": ["minute", 15, 96], "1W": ["hour", 4, 42], "1M": ["day", 1, 30] };
async function drawChart(box, pool, range, live) {
  const tabs = el("div", { className: "seg small" }, ...Object.keys(RANGES).map((k) =>
    el("button", { type: "button", textContent: k, "aria-pressed": String(k === range), onclick: () => drawChart(box, pool, k, live) })));
  const area = el("div", { className: "plot" }, el("p", { className: "wait", textContent: "Loading the chart…" }));
  box.replaceChildren(el("div", { className: "chead" }, el("span", { textContent: "Price" }), tabs), area);
  try {
    const [tf, agg, limit] = RANGES[range];
    const res = await poolOhlcv(pool, tf, agg, limit, "base");
    if (!live()) return;
    const pts = (res?.data?.attributes?.ohlcv_list || []).map((x) => [x[0] * 1000, Number(x[4])]).filter((x) => x[1] > 0).sort((a, b) => a[0] - b[0]);
    if (pts.length < 2) { area.replaceChildren(el("p", { className: "muted", textContent: "Not enough trades to chart yet." })); return; }
    area.replaceChildren(svgChart(pts));
  } catch (e) {
    if (live()) area.replaceChildren(el("p", { className: "muted", textContent: e?.message || "Couldn't load the chart." }));
  }
}

function svgChart(pts) {
  const W = 600, H = 190, P = 6;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const X = (x) => P + ((x - x0) / (x1 - x0 || 1)) * (W - 2 * P);
  const Y = (y) => H - P - ((y - y0) / (y1 - y0 || 1)) * (H - 2 * P);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
  const up = ys.at(-1) >= ys[0];
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", up ? "up" : "down");
  svg.setAttribute("role", "img");
  const change = ((ys.at(-1) - ys[0]) / ys[0]) * 100;
  svg.setAttribute("aria-label", `Price from ${usd(ys[0], { price: true })} to ${usd(ys.at(-1), { price: true })}, ${pct(change)}`);
  const area = document.createElementNS(NS, "path");
  area.setAttribute("d", `${line}L${X(x1)},${H}L${X(x0)},${H}Z`);
  area.setAttribute("class", "fill");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", line);
  path.setAttribute("class", "line");
  path.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(area, path);
  // Hover: the price at that point.
  const tip = el("div", { className: "tip", hidden: true });
  const wrap = el("div", { className: "svgwrap" }, svg, tip, el("div", { className: "range" },
    el("span", { textContent: usd(y1, { price: true }) }), el("span", { className: `chg ${tone(change)}`, textContent: pct(change) }), el("span", { textContent: usd(y0, { price: true }) })));
  svg.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const t = x0 + ((e.clientX - r.left) / r.width) * (x1 - x0);
    const p = pts.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a));
    tip.hidden = false;
    tip.textContent = `${usd(p[1], { price: true })} · ${new Date(p[0]).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
    tip.style.left = `${Math.min(r.width - 150, Math.max(0, e.clientX - r.left - 70))}px`;
  });
  svg.addEventListener("pointerleave", () => { tip.hidden = true; });
  return wrap;
}
