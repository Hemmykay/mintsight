// The trade settings that the extension (settings page, pop-up, side panel, X) and the web
// app (app.mintsight.fun) share, and the one check every side runs on them. Loaded as a
// classic script by the settings page, the app bridge (src/content/appbridge.js) and the
// web app, and imported by jupiter.js.
//
// Shared: the amount buttons, slippage and the Jito tip. Never shared: API keys, the RPC
// URL (it can hold a key), the Mintsight wallet, positions, or anything else.
globalThis.MS_APPSYNC = (() => {
  // Three amounts, the same limits as the settings page.
  const LISTS = { buyPresetsSol: 10_000, sellPresetsPct: 100 };
  // Slippage in basis points: 0 is Auto (Jupiter estimates it for each trade). Up to 50%.
  const MAX_SLIPPAGE_BPS = 5000;
  // The Jito tip in SOL: 0 is Auto (Jupiter sets the fee and lands the trade). Up to 0.1 SOL,
  // a guard against typing one zero too few.
  const MAX_TIP_SOL = 0.1;
  const KEYS = [...Object.keys(LISTS), "slippageBps", "jitoTipSol"];

  const num = (v) => {
    const t = String(v ?? "").trim().replace(/^\$|%$/g, "").replace(",", ".");
    if (!/^\d*\.?\d+$/.test(t) || t.length > 12) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };
  // The cleaned value, or null when it isn't allowed. Lists take an array or text like
  // "0.1, 0.5, 1"; slippage takes basis points; the tip takes SOL.
  function clean(key, value) {
    if (key in LISTS) {
      const parts = typeof value === "string" ? value.split(/[\s,;]+/).filter(Boolean) : value;
      if (!Array.isArray(parts) || parts.length !== 3) return null;
      const nums = parts.map((p) => { const n = num(p); return n != null && n > 0 && n <= LISTS[key] ? n : null; });
      return nums.some((n) => n == null) ? null : nums.sort((a, b) => a - b);
    }
    if (key === "slippageBps") {
      const n = num(value);
      return n != null && Number.isInteger(n) && n >= 0 && n <= MAX_SLIPPAGE_BPS ? n : null;
    }
    if (key === "jitoTipSol") {
      const n = num(value);
      const places = (String(value).split(".")[1] || "").length; // at most 9: a lamport
      return n != null && n >= 0 && n <= MAX_TIP_SOL && places <= 9 ? n : null;
    }
    return null;
  }
  // What a person typed in a settings field: slippage in percent, the tip in SOL, and an
  // empty field or "auto" for Auto. The stored value, or null when it isn't allowed.
  function fromText(key, text) {
    const t = String(text ?? "").trim().toLowerCase();
    if (key === "slippageBps" || key === "jitoTipSol") {
      if (!t || t === "auto") return 0;
      if (key === "jitoTipSol") return clean(key, t.replace(/\s*sol$/, ""));
      const pct = num(t);
      if (pct == null || !/^\d*\.?\d{0,2}%?$/.test(t)) return null;
      return clean(key, Math.round(pct * 100));
    }
    return clean(key, t);
  }
  // How a stored value shows in a field ("" for Auto).
  function toText(key, value) {
    if (key === "slippageBps") return value ? String(value / 100) : "";
    if (key === "jitoTipSol") return value ? String(value) : "";
    return Array.isArray(value) ? value.join(", ") : "";
  }
  return Object.freeze({ KEYS: Object.freeze(KEYS), MAX: Object.freeze({ ...LISTS, slippageBps: MAX_SLIPPAGE_BPS, jitoTipSol: MAX_TIP_SOL }), clean, fromText, toText });
})();
