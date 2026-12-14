// Buy and sell on the web app, the way the extension's trade sheet does it: Jupiter builds
// the swap (the extension's jupiter.js, with Mintsight's referral), Mintsight checks it is
// for this wallet and this amount, the user approves it in their own wallet, and only that
// exact signed swap is sent. SOL to pay, or a share of what the wallet holds to sell.
import { buyOrder, execute } from "./mintsight/bg/jupiter.js";
import { balances } from "./mintsight/bg/solana.js";
import * as W from "./wallet.js";
import { account, onAccount, openMenu, refreshHoldings } from "./account.js";
import { el, usd, amount, SOL_MINT, short, tick } from "./ui.js";
import { prefs, onPrefs } from "./settings.js";

const SOL_RESERVE = 10_000_000n; // 0.01 SOL stays for network fees
// The amount buttons: the app's trade settings, the same as the extension's (settings.js).
const BUY = () => prefs.buyPresetsSol;
const SELL = () => prefs.sellPresetsPct;
onPrefs(() => {
  if (!s || s.busy) return;
  if (!SELL().includes(s.pct)) s.pct = SELL()[1] ?? SELL()[0];
  draw(); quote();
});

// "1.5" in a token with 9 decimals -> 1500000000n; null unless a positive amount.
function toRaw(text, decimals) {
  const m = String(text || "").trim().replace(",", ".").match(/^(\d*)(?:\.(\d*))?$/);
  if (!m || (!m[1] && !m[2])) return null;
  const raw = BigInt((m[1] || "0") + (m[2] || "").slice(0, decimals).padEnd(decimals, "0"));
  return raw > 0n ? raw : null;
}
const fromRaw = (raw, decimals) => Number(raw) / 10 ** decimals;

let s = null; // { t, box, mode, amount, pct, sol, held, heldDecimals, quote, busy, msg, seq }
let unwatch = null;

export function mountTrade(box, t) {
  if (!s || s.t.mint !== t.mint) {
    s = { t, box, mode: "buy", amount: String(BUY()[0]), pct: SELL()[1] ?? 50, sol: null, held: null, heldDecimals: null, quote: null, busy: "", msg: null, seq: 0 };
    unwatch?.();
    unwatch = onAccount(() => { if (s) { s.sol = s.held = null; loadBalances(); draw(); quote(); } });
    loadBalances();
  } else {
    Object.assign(s, { t, box });
  }
  draw();
  quote();
}

async function loadBalances() {
  const w = account.wallet, mint = s?.t.mint;
  if (!w || !mint) return;
  try {
    const list = await balances(w.address, mint);
    if (!s || s.t.mint !== mint || account.wallet !== w) return;
    s.sol = list.find((b) => b.mint === SOL_MINT)?.raw ?? "0";
    const h = list.find((b) => b.mint === mint);
    s.held = h?.raw ?? "0";
    s.heldDecimals = h?.decimals ?? s.t.decimals ?? null;
    draw();
    quote();
  } catch { /* balances are a help, not a must: the swap itself still checks */ }
}

function spend() {
  if (s.mode === "buy") return toRaw(s.amount, 9);
  if (!s.held || BigInt(s.held) === 0n) return null;
  const raw = BigInt(s.held);
  return s.pct >= 100 ? raw : (raw * BigInt(s.pct)) / 100n || null;
}
function short_() {
  const x = spend();
  if (!account.wallet || x == null) return null;
  if (s.mode === "buy" && s.sol != null && x > BigInt(s.sol) - SOL_RESERVE) return "Not enough SOL (0.01 SOL stays for network fees).";
  return null;
}
const order = (taker) => ({
  mint: s.mode === "buy" ? s.t.mint : SOL_MINT,
  inputMint: s.mode === "buy" ? SOL_MINT : s.t.mint,
  amount: String(spend()),
  ...(taker ? { taker } : {}),
});

let qTimer = null;
function quote() {
  clearTimeout(qTimer);
  if (!s) return;
  s.quote = null;
  const mine = ++s.seq;
  if (spend() == null) { drawQuote(); return; }
  drawQuote("Getting a price from Jupiter…");
  qTimer = setTimeout(async () => {
    try {
      const q = await buyOrder(order());
      if (!s || mine !== s.seq) return;
      s.quote = q;
      drawQuote();
    } catch (e) {
      if (s && mine === s.seq) drawQuote(e?.message || "No price right now.", "warn");
    }
  }, 300);
}

function draw() {
  const { box, t } = s;
  const sym = t.symbol ? tick(t.symbol) : "this token";
  const w = account.wallet;
  const seg = el("div", { className: "seg wide" }, ...["buy", "sell"].map((m) =>
    el("button", { type: "button", textContent: m === "buy" ? "Buy" : "Sell", "aria-pressed": String(s.mode === m),
      onclick: () => { s.mode = m; s.msg = null; draw(); quote(); } })));
  const chips = s.mode === "buy"
    ? el("div", { className: "chips" }, ...BUY().map((a) => el("button", { type: "button", textContent: `${a} SOL`, "aria-pressed": String(s.amount === String(a)),
        onclick: () => { s.amount = String(a); draw(); quote(); } })),
      el("input", { type: "text", inputMode: "decimal", placeholder: "Other", "aria-label": "Amount of SOL to spend", value: BUY().map(String).includes(s.amount) ? "" : s.amount,
        oninput: (e) => { s.amount = e.target.value; for (const b of box.querySelectorAll(".chips button")) b.setAttribute("aria-pressed", "false"); quote(); } }))
    : el("div", { className: "chips" }, ...SELL().map((p) => el("button", { type: "button", textContent: p >= 100 ? "Max" : `${p}%`, "aria-pressed": String(s.pct === p),
        onclick: () => { s.pct = p; draw(); quote(); } })));
  const bal = !w ? null
    : s.mode === "buy" ? (s.sol != null ? `Balance: ${amount(fromRaw(s.sol, 9))} SOL` : "Reading your balance…")
    : s.held == null ? "Reading your balance…"
    : BigInt(s.held) === 0n ? `This wallet holds no ${sym}.`
    : `You hold ${s.heldDecimals != null ? amount(fromRaw(s.held, s.heldDecimals)) : "some"} ${sym}.`;
  const why = short_();
  const go = el("button", { type: "button", className: `go ${s.mode}`, disabled: !!s.busy || (w && (spend() == null || !!why)),
    textContent: s.busy || (!w ? "Connect wallet to trade" : s.mode === "buy" ? `Buy ${sym}` : `Sell ${sym}`),
    onclick: (e) => (w ? submit(e) : openMenu()) });
  box.replaceChildren(...[
    el("h3", { textContent: "Trade" }), seg, chips,
    bal ? el("p", { className: "muted small", textContent: bal }) : null,
    el("div", { className: "quote", role: "status" }),
    why ? el("p", { className: "warn small", textContent: why }) : null,
    go,
    s.msg ? el("p", { className: `msg ${s.msg.tone || ""}` }, s.msg.text, s.msg.link ? " " : "", s.msg.link || "") : null,
    el("p", { className: "muted tiny", textContent: `Through Jupiter. ${feeText()} ${w ? `Signing with ${w.name} (${short(w.address)}).` : ""}` })].filter(Boolean));
  drawQuote();
}

function drawQuote(text, cls) {
  const q = s?.box.querySelector(".quote");
  if (!q) return;
  if (text) { q.replaceChildren(el("span", { className: cls || "muted", textContent: text })); return; }
  const r = s.quote;
  if (!r) { q.replaceChildren(); return; }
  const outDec = s.mode === "buy" ? s.t.decimals : 9;
  const got = outDec != null ? `${amount(fromRaw(r.outAmount, outDec))} ${s.mode === "buy" ? tick(s.t.symbol) : "SOL"}` : null;
  const usdOut = r.outUsd ? usd(r.outUsd) : null;
  const imp = r.priceImpactPct;
  q.replaceChildren(
    el("span", {}, "You get ≈ ", el("b", { textContent: got || usdOut || "—" }), got && usdOut ? el("span", { className: "muted", textContent: ` (${usdOut})` }) : ""),
    imp != null ? el("span", { className: imp > 3 ? "warn" : "muted", textContent: `Impact ${imp < 0.01 ? "<0.01" : imp.toFixed(imp < 10 ? 1 : 0)}%` }) : "",
    el("span", { className: "muted", textContent: landText(r) }));
}

// "Slippage Auto 0.5% · Tip Auto": what this trade allows and pays to land (trade settings).
export function landText(r) {
  const slip = Number(r?.slippageBps);
  const s = `Slippage ${prefs.slippageBps ? "" : "Auto "}${Number.isFinite(slip) && slip > 0 ? `${slip / 100}%` : ""}`.trim();
  const tip = r?.tipLamports ? `Tip ${r.tipLamports / 1e9} SOL` : "Tip Auto";
  return `${s} · ${tip}`;
}

// Mintsight's referral fee on Jupiter swaps (referrals.js, or the admin's setting).
function feeText() {
  const bps = globalThis.MS_REFERRALS?.jupiterAccount ? Number(globalThis.MS_REFERRALS.jupiterFeeBps) || 0 : 0;
  return bps ? `A ${bps / 100}% Mintsight fee is included in the price.` : "No Mintsight fee.";
}

const solscan = (sig) => el("a", { href: `https://solscan.io/tx/${sig}`, target: "_blank", rel: "noopener", textContent: "View on Solscan" });

async function submit(e) {
  // Only a real click on the button starts a swap.
  if (!e?.isTrusted) return;
  const w = account.wallet;
  if (!w || !s || s.busy || spend() == null || short_()) return;
  const t = s.t, mode = s.mode;
  const set = (busy, msg) => { s.busy = busy; s.msg = msg; draw(); };
  try {
    set("Preparing…", { text: "Jupiter is building the swap…" });
    const o = await buyOrder(order(w.address));
    set(`Approve in ${w.name}…`, { text: `Approve the swap in ${w.name}. Nothing is sent until you do.` });
    let signed;
    try { signed = await W.sign(w.name, w.address, o.transaction); }
    catch (err) { set("", err.rejected ? { text: "Swap cancelled in the wallet. Nothing was sent." } : { text: err.message, tone: "warn" }); return; }
    let sig = signed.signature || null;
    if (signed.signed) {
      set("Sending…", { text: "Sending the swap…" });
      const ex = await execute({ signedTransaction: signed.signed, requestId: o.requestId });
      if (!ex.ok) { set("", { text: ex.error || "The swap failed.", tone: "warn", link: ex.signature ? solscan(ex.signature) : null }); return; }
      sig = ex.signature;
    }
    const outDec = mode === "buy" ? t.decimals : 9;
    const got = outDec != null && Number(o.outAmount) > 0 ? amount(fromRaw(o.outAmount, outDec)) : null;
    set("", { text: mode === "buy" ? `Bought ≈ ${got || ""} ${tick(t.symbol)}.` : `Sold for ≈ ${got || ""} SOL.`, tone: "ok", link: sig ? solscan(sig) : null });
    // Balances settle on Solana in a few seconds.
    setTimeout(loadBalances, 2500);
    setTimeout(() => { loadBalances(); refreshHoldings(); }, 8000);
  } catch (err) {
    set("", { text: err?.message || "The swap failed.", tone: "warn" });
  }
}
