// The admin's remote settings (referrals, trade platforms, feature switches) from the
// proxy's /v1/config, kept in chrome.storage.local "remoteConfig". referrals.js checks
// them and applies them in every page; this only fetches. Checked at most every 10
// minutes, when the background worker is busy anyway.
import { proxyFetch, proxyUrl } from "./proxy.js";

const EVERY_MS = 10 * 60_000;
let lastTry = 0;

export async function refreshRemote(force = false) {
  if (!proxyUrl()) return;
  if (!force && Date.now() - lastTry < EVERY_MS) return;
  lastTry = Date.now();
  try {
    const res = await proxyFetch("/config");
    if (!res.ok) return;
    const body = await res.json();
    const { remoteConfig: had } = await chrome.storage.local.get({ remoteConfig: null });
    // Never saved by the admin yet: keep the built-in values (and clear an old copy only
    // if the admin's settings were removed).
    if (!body?.updatedAt) { if (had) await chrome.storage.local.remove("remoteConfig"); return; }
    if (had?.updatedAt === body.updatedAt) return;
    await chrome.storage.local.set({ remoteConfig: { config: body.config, updatedAt: body.updatedAt } });
  } catch {
    // Offline or the proxy is down: the last settings stay.
  }
}

// Which feature each message needs. When the admin turns one off, these are refused.
const NEEDS = {
  buyOrder: ["trade"], executeSwap: ["trade"], burnerSwap: ["trade", "mintsightWallet"],
  burnerCreate: ["mintsightWallet"], launches: ["launches"], bundle: ["bundles"],
};
export function turnedOff(type) {
  const f = globalThis.MS_FLAGS?.features || {};
  return (NEEDS[type] || []).some((k) => f[k] === false);
}
