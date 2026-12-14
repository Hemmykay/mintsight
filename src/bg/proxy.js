// Mintsight's data proxy (proxy/ in this repo, a Cloudflare Worker). It holds
// Mintsight's CoinGecko key, private Solana RPC and RugCheck key, so users don't need
// their own. Used whenever a user hasn't set up their own key or RPC.

export const proxyUrl = () => (globalThis.MS_PROXY?.url || "").replace(/\/+$/, "");
const fallbackUrl = () => (globalThis.MS_PROXY?.fallback || "").replace(/\/+$/, "");
// Set when api.mintsight.fun didn't answer (for example before its DNS is live): the
// Worker's own address is used for the next ten minutes, then the main one is tried again.
let useFallbackUntil = 0;

// A random id made once per install, so the proxy can share its allowance fairly.
let installId = null;
async function install() {
  if (installId) return installId;
  const { installId: saved } = await chrome.storage.local.get({ installId: "" });
  installId = saved || crypto.randomUUID();
  if (!saved) await chrome.storage.local.set({ installId });
  return installId;
}

export async function proxyFetch(path, init = {}) {
  const opts = { ...init, headers: { ...(init.headers || {}), "x-mintsight-install": await install() } };
  const go = (base) => fetch(`${base}/v1${path}`, { ...opts, signal: init.signal || AbortSignal.timeout(15_000) });
  const backup = fallbackUrl();
  if (backup && Date.now() < useFallbackUntil) return go(backup);
  try {
    return await go(proxyUrl());
  } catch (err) {
    // Only a failed connection (no DNS, refused) switches over; a timeout or an abort doesn't.
    if (!backup || err?.name === "TimeoutError" || err?.name === "AbortError") throw err;
    useFallbackUntil = Date.now() + 10 * 60_000;
    return go(backup);
  }
}
