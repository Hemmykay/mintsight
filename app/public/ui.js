// Small helpers shared by the app's modules: building elements, numbers, times, logos.
export const $ = (id) => document.getElementById(id);

// el("div", { className: "x", onclick }, child, "text", [more]) — properties, not attributes.
export function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(n.dataset, v);
    else if (k.startsWith("aria-") || k === "role") n.setAttribute(k, v);
    else n[k] = v;
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : String(kid));
  return n;
}

export const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const num = (v) => (v == null || v === "" || !isFinite(Number(v)) ? null : Number(v));
// "$WIF" for a ticker, whether or not the token's own symbol starts with $.
export const tick = (sym) => `$${String(sym || "").replace(/^\$+/, "")}`;
export const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "");

// $1.2K, $3.4M, $12.5B; small prices keep their significant digits.
export function usd(n, { price = false } = {}) {
  if (n == null || !isFinite(n)) return "—";
  const a = Math.abs(n);
  if (!price || a >= 1) {
    if (a >= 1e9) return `$${(n / 1e9).toFixed(a >= 1e10 ? 1 : 2)}B`;
    if (a >= 1e6) return `$${(n / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
    if (a >= 1e3) return `$${(n / 1e3).toFixed(a >= 1e4 ? 1 : 2)}K`;
    return `$${n.toFixed(a >= 100 ? 0 : 2)}`;
  }
  if (a === 0) return "$0";
  // 0.0000123 -> $0.0₄123
  const zeros = Math.max(0, Math.floor(-Math.log10(a)));
  if (zeros >= 4) {
    const sub = String(zeros - 1).split("").map((d) => "₀₁₂₃₄₅₆₇₈₉"[d]).join("");
    return `$0.0${sub}${Math.round(a * 10 ** (zeros + 3))}`;
  }
  return `$${n.toPrecision(4).replace(/0+$/, "").replace(/\.$/, "")}`;
}
export const pct = (n) => (n == null || !isFinite(n) ? "—" : `${n > 0 ? "+" : ""}${Math.abs(n) >= 100 ? Math.round(n) : n.toFixed(1)}%`);
export const tone = (n) => (n == null ? "" : n > 0 ? "up" : n < 0 ? "down" : "");
export function amount(n) {
  if (n == null || !isFinite(n)) return "—";
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(1)}K`;
  return n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : n >= 1 ? 3 : 6 });
}

// "12s", "4m", "3h", "2d" since a time (ms).
export function ago(t, now = Date.now()) {
  if (!t) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// A token's logo, or its first letter on a tinted square when there is none (or it fails).
export function logo(src, symbol, cls = "logo") {
  const letter = el("span", { className: `${cls} letter`, textContent: String(symbol || "?").replace(/^\$/, "").slice(0, 1).toUpperCase() });
  if (!src || !/^https:\/\//.test(src)) return letter;
  const img = el("img", { className: cls, src, alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer" });
  img.addEventListener("error", () => img.replaceWith(letter), { once: true });
  return img;
}

// Launchpad logos, the same files and names as the card on X (content.js LP_FILES).
const LP_FILES = {
  "pump-fun": ["pump.fun.svg", "pump.fun"], "letsbonk-fun": ["letsbonk.fun.svg", "Bonk.fun"], "bags-fm": ["bags.fun.svg", "Bags"],
  "boop-fun": ["boop.svg", "Boop"], moonshot: ["moonshot.svg", "Moonshot"], heaven: ["heaven.svg", "Heaven"], stonkfun: ["stonkfun.svg", "StonkFun"],
  "raydium-launchlab": ["Raydium.svg", "Raydium"], "meteora-dbc": ["met-dbc.svg", "Meteora"], believe: ["Believe.svg", "Believe"],
  "jup-studio": ["jup-studio.svg", "Jupiter Studio"], metadao: ["metadao.svg", "MetaDAO"], etchy: [null, "Etchy"],
};
const BY_NAME = { "pump.fun": "pump-fun", letsbonk: "letsbonk-fun", "bonk.fun": "letsbonk-fun", bags: "bags-fm", "boop.fun": "boop-fun", boop: "boop-fun",
  moonshot: "moonshot", heaven: "heaven", stonkfun: "stonkfun", launchlab: "raydium-launchlab", "raydium launchlab": "raydium-launchlab",
  meteora: "meteora-dbc", "meteora bonding curve": "meteora-dbc", believe: "believe", "jupiter studio": "jup-studio", metadao: "metadao" };
const LP_ENDINGS = [[/pump$/, "pump-fun"], [/bonk$/, "letsbonk-fun"], [/BAGS$/, "bags-fm"], [/boop$/, "boop-fun"], [/jups$/, "jup-studio"], [/777$/, "heaven"], [/moon$/, "moonshot"]];
export function launchpadKey({ id, name, address } = {}) {
  if (id === "meteora-dbc" && /believe/i.test(name || "")) return "believe";
  if (id && LP_FILES[id]) return id;
  const byName = BY_NAME[String(name || "").toLowerCase()];
  if (byName) return byName;
  for (const [re, key] of LP_ENDINGS) if (re.test(address || "")) return key;
  return null;
}
// A small launchpad chip: its logo and name, or just the name.
export function launchpadChip(lp) {
  if (!lp?.name) return null;
  const key = launchpadKey(lp);
  const file = key && LP_FILES[key]?.[0];
  return el("span", { className: "lp", title: `Launched on ${lp.name}` },
    file ? el("img", { src: `icons/launchpads/${file}`, alt: "" }) : null, lp.name);
}

export async function copy(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) { const was = btn.textContent; btn.textContent = "Copied"; setTimeout(() => { btn.textContent = was; }, 1200); }
  } catch {}
}
