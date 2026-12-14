// Keeps Mintsight's web app (app.mintsight.fun) in step with the extension, so the side
// panel, the pop-up, X and the app show the same trade amount buttons and the app can
// reconnect the wallet chosen in the extension.
//
// To the app: the shared settings (src/shared/appsync.js) and the chosen wallet's name.
//   No keys, no RPC URL, no address, nothing about the Mintsight wallet. The wallet itself
//   decides whether it trusts the app; the app asks it silently and gets the address from it.
// From the app: only a change the user made by hand in the app's settings form. The browser
//   marks those events as trusted, and the page's own code can't fake one; postMessage
//   from the page never changes anything. Each value is checked before it is saved, and
//   only the shared settings can be changed this way.
(() => {
  if (globalThis.MS_APPBRIDGE) return;
  globalThis.MS_APPBRIDGE = true;
  const S = globalThis.MS_APPSYNC;
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };

  async function send() {
    if (!alive()) return;
    try {
      // With the defaults, so a setting never changed in the extension is the default there too.
      const sync = await chrome.storage.sync.get(Object.fromEntries(S.KEYS.map((k) => [k, globalThis.MS_DEFAULTS[k]])));
      const { wallet = "", walletKind = "" } = await chrome.storage.local.get(["wallet", "walletKind"]);
      const settings = {};
      for (const k of S.KEYS) { const v = S.clean(k, sync[k]); if (v != null) settings[k] = v; }
      window.postMessage({
        source: "mintsight-ext", type: "state", v: 1, settings,
        // A Wallet Standard wallet's name. The Mintsight wallet stays in the extension.
        wallet: walletKind === "mintsight" || typeof wallet !== "string" ? "" : wallet.slice(0, 64),
      }, location.origin);
    } catch { /* the extension was reloaded: the app keeps its own settings */ }
  }

  // The app asks when it starts (it may load after this script).
  window.addEventListener("message", (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    if (e.data?.source === "mintsight-app" && e.data.type === "hello") send();
  });

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "sync" && S.KEYS.some((k) => k in ch)) send();
    if (area === "local" && (ch.wallet || ch.walletKind)) send();
  });

  // A setting the user changed in the app. Capture phase, so the page can't stop it first.
  document.addEventListener("change", (e) => {
    if (!e.isTrusted || !alive()) return;
    const f = e.target;
    if (!(f instanceof HTMLInputElement) || !f.closest("form#msSettings")) return;
    const key = f.dataset.msSync;
    if (!S.KEYS.includes(key)) return;
    const value = S.fromText(key, f.value);
    if (value != null) chrome.storage.sync.set({ [key]: value }).catch(() => {});
  }, true);

  send();
})();
