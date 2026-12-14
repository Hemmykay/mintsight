// The web app's trade settings (the amount buttons), kept in this browser and, when the
// Mintsight extension is installed, the same as the extension's: the side panel, the
// pop-up, X and this app then show the same buttons. What is shared and how is in
// src/shared/appsync.js and src/content/appbridge.js. Changing a field here saves it here,
// and the extension saves it too, but only because the user typed it (see appbridge.js).
import { $, el } from "./ui.js";

const S = globalThis.MS_APPSYNC;
const D = globalThis.MS_DEFAULTS;
const KEY = "mintsight:settings";
const listeners = new Set();
let linked = false; // the extension answered
let extWallet = "";

function load() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch {}
  const out = {};
  for (const k of S.KEYS) out[k] = S.clean(k, saved[k]) ?? S.clean(k, D[k]);
  return out;
}
export const prefs = load();
export const onPrefs = (f) => { listeners.add(f); return () => listeners.delete(f); };
const save = () => localStorage.setItem(KEY, JSON.stringify(prefs));
const tell = () => { for (const f of listeners) { try { f(prefs); } catch {} } };

// The wallet chosen in the extension, for account.js. "" when none or the Mintsight wallet.
const walletListeners = new Set();
export const onExtensionWallet = (f) => { walletListeners.add(f); if (extWallet) f(extWallet); };

// The extension's settings. A page script could send this too, but it could just as well
// write localStorage itself: every value is checked the same way either way.
window.addEventListener("message", (e) => {
  const d = e.data;
  if (e.source !== window || e.origin !== location.origin || d?.source !== "mintsight-ext" || d.type !== "state") return;
  linked = true;
  let changed = false;
  for (const k of S.KEYS) {
    const v = S.clean(k, d.settings?.[k]);
    if (v != null && String(v) !== String(prefs[k])) { prefs[k] = v; changed = true; }
  }
  if (changed) { save(); tell(); }
  const w = typeof d.wallet === "string" ? d.wallet.slice(0, 64) : "";
  if (w !== extWallet) { extWallet = w; if (w) for (const f of walletListeners) { try { f(w); } catch {} } }
  drawForm();
});

// ---- the settings menu in the header ----------------------------------------------------
const FIELDS = [
  { key: "buyPresetsSol", label: "Buy buttons", unit: "SOL", hint: "Three amounts of SOL, e.g. 0.1, 0.5, 1", bad: "three amounts above 0, up to 10,000 SOL" },
  { key: "sellPresetsPct", label: "Sell buttons", unit: "%", hint: "Three shares of what you hold; 100 shows as Max", bad: "three numbers above 0, up to 100" },
  { key: "slippageBps", label: "Slippage", unit: "%", auto: true, hint: "Empty for Auto: Jupiter works out the slippage for each trade.", bad: "a percent from 0.01 to 50, or empty for Auto" },
  { key: "jitoTipSol", label: "Jito tip", unit: "SOL", auto: true, hint: "Empty for Auto: Jupiter sets the fee and lands the trade. A tip is paid on every trade.", bad: "up to 0.1 SOL, or empty for Auto" },
];
const show = (k) => S.toText(k, prefs[k]);

function drawForm() {
  const m = $("setMenu");
  if (!m || m.hidden) return;
  for (const f of m.querySelectorAll("input[data-ms-sync]")) if (document.activeElement !== f) { f.value = show(f.dataset.msSync); f.classList.remove("bad"); }
  m.querySelector(".sync").textContent = linked
    ? "Shared with the Mintsight extension: the side panel, the pop-up and X use the same buttons."
    : "Saved in this browser. With the Mintsight extension installed, these are shared with X and the side panel.";
}

function buildMenu() {
  const m = $("setMenu");
  const msg = el("p", { className: "note", hidden: true });
  const form = el("form", { id: "msSettings", onsubmit: (e) => { e.preventDefault(); document.activeElement?.blur?.(); } },
    ...FIELDS.map((f) => el("label", { className: "setting" },
      el("span", {}, el("b", { textContent: f.label }), ` (${f.unit})`),
      el("input", { type: "text", inputMode: "decimal", maxLength: 40, spellcheck: false, autocomplete: "off", value: show(f.key), placeholder: f.auto ? "Auto" : "", "aria-describedby": `${f.key}Hint`, dataset: { msSync: f.key },
        onchange: (e) => {
          const v = S.fromText(f.key, e.target.value);
          e.target.classList.toggle("bad", v == null);
          msg.hidden = v != null;
          msg.textContent = v != null ? "" : `${f.label}: ${f.bad}.`;
          if (v == null) return;
          prefs[f.key] = v; save(); tell();
          e.target.value = show(f.key);
        } }),
      el("small", { id: `${f.key}Hint`, textContent: f.hint }))),
    el("button", { type: "submit", hidden: true }));
  m.replaceChildren(el("p", { className: "who" }, el("b", { textContent: "Trade settings" })), form, msg, el("p", { className: "note sync" }));
}

export function startSettings() {
  const b = $("setBtn"), m = $("setMenu");
  buildMenu();
  const close = () => { m.hidden = true; b.setAttribute("aria-expanded", "false"); };
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!m.hidden) return close();
    // One menu at a time: the wallet menu closes.
    $("walletMenu").hidden = true; $("walletBtn").setAttribute("aria-expanded", "false");
    m.hidden = false; b.setAttribute("aria-expanded", "true"); drawForm();
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".setbox")) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  // Ask the extension for its settings (its script may have run before this one).
  window.postMessage({ source: "mintsight-app", type: "hello" }, location.origin);
}
