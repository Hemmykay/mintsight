// app.mintsight.fun: Mintsight for people who aren't on X. Live columns below (board.js),
// the token panel above (detail.js), a wallet in the header (account.js). The address of
// the open token is kept in the URL (#<mint>), so a token page can be shared.
import { proxyFetch } from "./mintsight/bg/proxy.js";
import { report } from "./mintsight/bg/analyze.js";
import { startBoard, setSelected } from "./board.js";
import { showToken, setPicker } from "./detail.js";
import { startAccount } from "./account.js";
import { startSettings } from "./settings.js";
import { $, el, ADDR, tick } from "./ui.js";

// StonkFun's feed through the proxy (its API doesn't allow reads from web pages).
globalThis.MS_STONK_FETCH = (_url, init) => proxyFetch("/stonkfun/launches", init);

// Mintsight's admin settings (referral codes, switches), as the extension applies them.
proxyFetch("/config").then((r) => (r.ok ? r.json() : null)).then((c) => c && globalThis.MS_applyRemote?.(c)).catch(() => {});

function pick(mint, hint) {
  if (!ADDR.test(mint || "")) return;
  history.replaceState(null, "", `#${mint}`);
  setSelected(mint);
  document.title = `${hint?.symbol ? `${tick(hint.symbol)} · ` : ""}Mintsight`;
  showToken(mint, hint);
}
setPicker(pick);

// Search: an address opens that token; a ticker opens the token Mintsight's report picks
// (the first or most liquid with exactly that ticker).
$("search").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("q").value.trim();
  if (!q) return;
  if (ADDR.test(q)) { pick(q, {}); return; }
  const sym = q.replace(/^\$/, "").trim();
  if (!/^[\p{L}\p{N}._-]{1,24}$/u.test(sym)) return;
  const box = $("detail");
  box.classList.add("open");
  box.replaceChildren(el("p", { className: "wait pad", textContent: `Looking for $${sym.toUpperCase()} on Solana…` }));
  try {
    const r = await report({ symbol: sym, deep: false });
    const c = r.candidates.find((x) => x.address === r.selected) || r.candidates[0];
    if (!c) { box.replaceChildren(el("p", { className: "muted pad", textContent: `No Solana token found with the ticker $${sym.toUpperCase()}.` })); return; }
    pick(c.address, { symbol: c.symbol, name: c.name, image: c.image, launchpad: c.launchpad });
  } catch (err) {
    box.replaceChildren(el("p", { className: "muted pad", textContent: err?.message || "The search didn't work. Try again." }));
  }
});

startSettings();
startAccount();
startBoard(pick);
const fromHash = () => { const m = location.hash.slice(1); if (ADDR.test(m)) pick(m, {}); };
window.addEventListener("hashchange", fromHash);
fromHash();
