// The connected wallet on the web app: which one (remembered in this browser by name only,
// like the extension), its address, and the header button and menu. The address comes from
// the wallet each time; a silent reconnect works only if the wallet still trusts this site.
import * as W from "./wallet.js";
import { $, el, short, copy, usd, amount, logo, tick, SOL_MINT } from "./ui.js";
import { balances } from "./mintsight/bg/solana.js";
import { onExtensionWallet } from "./settings.js";

const KEY = "mintsight:webWallet";
export const account = { wallet: null };
const listeners = new Set();
export const onAccount = (f) => { listeners.add(f); return () => listeners.delete(f); };
const tell = () => { drawButton(); if (account.wallet) holdings(); for (const f of listeners) { try { f(account.wallet); } catch {} } };

// What the connected wallet holds: SOL and every token worth a cent or more, priced by
// CoinGecko. Read again when the menu opens, at most every 20 seconds.
const hold = { address: null, at: 0, list: null, error: null, loading: null };
async function holdings(force = false) {
  const w = account.wallet;
  if (!w) return null;
  if (hold.address !== w.address) Object.assign(hold, { address: w.address, at: 0, list: null, error: null, loading: null });
  if (!force && hold.list && Date.now() - hold.at < 20_000) return hold.list;
  if (hold.loading) return hold.loading;
  const addr = w.address;
  hold.loading = balances(addr, null, { all: true }).then((list) => {
    if (hold.address !== addr) return null;
    Object.assign(hold, { list, at: Date.now(), error: null });
    return list;
  }, (e) => {
    if (hold.address === addr) hold.error = e?.message || "Couldn't read this wallet.";
    return null;
  }).finally(() => { if (hold.address === addr) hold.loading = null; drawButton(); });
  return hold.loading;
}
export const refreshHoldings = () => holdings(true).then(() => { if (!$("walletMenu").hidden) openMenu(); });

function drawButton() {
  const b = $("walletBtn");
  const sol = account.wallet && hold.address === account.wallet.address ? hold.list?.find((x) => x.mint === SOL_MINT) : null;
  b.textContent = account.wallet ? (sol ? `${amount(sol.amount)} SOL · ${short(account.wallet.address)}` : short(account.wallet.address)) : "Connect wallet";
  b.classList.toggle("primary", !account.wallet);
  b.title = account.wallet ? `${account.wallet.name}: ${account.wallet.address}` : "Connect Phantom, Backpack, Solflare or another Solana wallet";
}

export async function connectTo(name) {
  menuNote(`Approve the connection in ${name}…`);
  try {
    const w = await W.connect(name);
    account.wallet = w;
    localStorage.setItem(KEY, w.name);
    closeMenu();
    tell();
    return w;
  } catch (e) {
    menuNote(/reject|declin|cancel|denied/i.test(String(e?.message)) ? "Connection cancelled." : e?.message || "The wallet didn't connect.");
    return null;
  }
}

export async function disconnect() {
  const name = account.wallet?.name;
  account.wallet = null;
  localStorage.removeItem(KEY);
  closeMenu();
  tell();
  if (name) await W.disconnect(name);
}

// ---- the menu under the header button --------------------------------------------------
let note = null;
const menuNote = (text) => { if (note) { note.textContent = text; note.hidden = !text; } };
function closeMenu() { $("walletMenu").hidden = true; $("walletBtn").setAttribute("aria-expanded", "false"); }
export function openMenu() {
  const m = $("walletMenu");
  note = el("p", { className: "note", hidden: true });
  if (account.wallet) {
    const w = account.wallet;
    const list = hold.address === w.address ? hold.list : null;
    const total = list ? list.reduce((t, b) => t + (b.usd || 0), 0) : null;
    const rows = list
      ? el("ul", { className: "holdings" }, ...list.map((b) => {
          const sym = b.mint === SOL_MINT ? "SOL" : tick(b.symbol || "?");
          const li = el("li", {},
            logo(b.image, b.symbol || "?", "coin"),
            el("span", { className: "who2" }, el("b", { textContent: sym, title: b.name || "" }), el("small", { textContent: amount(b.amount) })),
            el("span", { className: "val", textContent: b.usd != null ? usd(b.usd) : "—" }));
          if (b.mint === SOL_MINT) return li;
          li.tabIndex = 0; li.className = "open"; li.title = `Open ${sym}`;
          const go = () => { closeMenu(); location.hash = b.mint; };
          li.addEventListener("click", go);
          li.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
          return li;
        }))
      : el("p", { className: "note", textContent: hold.error || "Reading what this wallet holds…" });
    m.classList.add("wide");
    m.replaceChildren(
      el("p", { className: "who" }, el("b", { textContent: w.name }), el("span", { textContent: short(w.address) })),
      el("div", { className: "total" }, el("span", { textContent: "Wallet value" }), el("b", { textContent: total != null ? usd(total) : "…" }),
        el("button", { type: "button", className: "mini", textContent: "Refresh", onclick: (e) => { e.stopPropagation(); e.currentTarget.textContent = "Reading…"; refreshHoldings(); } })),
      rows,
      el("button", { type: "button", textContent: "Copy address", onclick: (e) => copy(w.address, e.currentTarget) }),
      el("a", { href: `https://solscan.io/account/${w.address}`, target: "_blank", rel: "noopener", textContent: "View on Solscan" }),
      el("button", { type: "button", textContent: "Disconnect", onclick: disconnect }));
  } else {
    m.classList.remove("wide");
    const list = W.list();
    m.replaceChildren(
      el("p", { className: "who" }, el("b", { textContent: "Connect a wallet" }), el("span", { textContent: "You approve in the wallet. Mintsight never sees a key." })),
      ...(list.length
        ? list.map((w) => el("button", { type: "button", className: "wallet", onclick: () => connectTo(w.name) }, w.icon ? el("img", { src: w.icon, alt: "" }) : null, w.name))
        : [el("p", { className: "note" }, "No Solana wallet found in this browser. Install ",
          el("a", { href: "https://phantom.com/download", target: "_blank", rel: "noopener", textContent: "Phantom" }), ", Backpack or Solflare, then reload.")]),
      note);
  }
  m.hidden = false;
  $("walletBtn").setAttribute("aria-expanded", "true");
  // One menu at a time: the settings menu closes.
  $("setMenu").hidden = true; $("setBtn").setAttribute("aria-expanded", "false");
  if (account.wallet && (!hold.list || hold.address !== account.wallet.address || Date.now() - hold.at > 20_000) && !hold.loading) {
    holdings().then(() => { if (!m.hidden) openMenu(); });
  }
}

export function startAccount() {
  drawButton();
  const b = $("walletBtn");
  b.setAttribute("aria-haspopup", "true");
  b.addEventListener("click", (e) => { e.stopPropagation(); if ($("walletMenu").hidden) openMenu(); else closeMenu(); });
  document.addEventListener("click", (e) => { if (!e.target.closest(".walletbox")) closeMenu(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
  // The wallet used last time here, else the one chosen in the Mintsight extension, if it
  // still trusts this site (no window opens; the address comes from the wallet).
  const own = localStorage.getItem(KEY);
  if (own) restore(own);
  else onExtensionWallet((name) => { if (!localStorage.getItem(KEY) && !account.wallet) restore(name, true); });
}

const tried = new Set();
function restore(name, remember = false) {
  const tryRestore = async () => {
    if (tried.has(name) || account.wallet || !W.list().some((w) => w.name === name)) return;
    tried.add(name);
    const w = await W.connect(name, { silent: true }).catch(() => null);
    if (w && !account.wallet) { account.wallet = w; if (remember) localStorage.setItem(KEY, w.name); tell(); }
  };
  W.onWallets(tryRestore);
  tryRestore();
  setTimeout(tryRestore, 800); // wallets that announce themselves a little later
}
