// Background service worker: answers the content script's questions.
import "../shared/defaults.js";
import { report, tickerExists, mintsThatAreTokens, solanaVersion } from "./analyze.js";
import { mintCheck, balances } from "./solana.js";
import { rugReport } from "./rugcheck.js";
import { hasKey, tokensMulti, poolOhlcv } from "./coingecko.js";
import { metadataLogoUrls, mayFetch, onchainMeta } from "./metadata.js";
import { buyOrder, execute } from "./jupiter.js";
import { warmTags } from "./tags.js";
import { launchBundle } from "./bundles.js";
import { launchTool } from "./launchtools.js";
import { launches } from "./launches.js";
import { siteAge, siteAgeText } from "./siteage.js";
import { closeSigner } from "./signerwin.js";
import * as burner from "./burner.js";
import * as clipboard from "./clipboard.js";
import { memoized, forgetBalances } from "./memo.js";
import { refreshRemote, turnedOff } from "./remote.js";

const handlers = {
  status: async () => ({ hasKey: await hasKey() }),
  report: (m) => report({ symbol: m.symbol, focus: m.focus }),
  tickerExists: (m) => tickerExists(m.symbol),
  solanaVersion: (m) => solanaVersion(m.symbol),
  mintsThatAreTokens: (m) => mintsThatAreTokens(m.addresses.slice(0, 120)),
  mintCheck: (m) => mintCheck(m.mint),
  rugcheck: (m) => rugReport(m.mint),
  launches: () => launches(),
  // The Mintsight wallet (burner.js). burnerSwap comes from the trade panel; the rest
  // only from Mintsight's own pages (OWN_PAGES_ONLY).
  burnerStatus: () => burner.status(),
  burnerCreate: (m) => burner.create({ password: m.password }),
  burnerUnlock: (m) => burner.unlock({ password: m.password }),
  burnerLock: () => burner.lock(),
  burnerExport: (m) => burner.exportKey({ password: m.password }),
  burnerRemove: (m) => burner.remove({ password: m.password }),
  burnerSwap: (m) => burner.swap({ requestId: m.requestId }),
  // An exported key is wiped from the clipboard after a while (clipboard.js).
  clipboardWipeLater: () => clipboard.wipeLater(),
  clipboardWiped: () => clipboard.wiped(),
  // The launch block's buyers (bundles.js) and the tool that made the token (launchtools.js).
  bundle: async (m) => {
    const b = await launchBundle({ mint: m.mint, launchedAt: m.launchedAt }).catch(() => ({ status: "unknown" }));
    const tool = await launchTool({ mint: m.mint, sigs: b.sigs || [] }).catch(() => null);
    return { ...b, tool };
  },
  image: (m) => imageAsDataUrl(m.url),
  logo: (m) => tokenLogo(m.mint, m.fallback),
  balances: (m) => walletBalances(m.owner, m.also),
  // The popup's positions: everything the wallet holds that CoinGecko can price.
  positions: (m) => walletBalances(m.owner, null, { all: true, first: Array.isArray(m.first) ? m.first.slice(0, 20) : [] }),
  chart: (m) => chart(m.pool, m.token, m.range),
  siteAge: async (m) => { const r = await siteAge(Array.isArray(m.websites) ? m.websites.slice(0, 5) : []); return { ...r, line: siteAgeText(r) }; },
  buyOrder: (m) => buyOrder(m),
  executeSwap: (m) => execute(m),
  openSettings: () => chrome.runtime.openOptionsPage(),
  // Settings page: one cheap call to prove the key and plan work.
  testKey: async () => {
    const res = await tokensMulti([globalThis.MS_SOL_MINT]);
    const sol = res?.data?.[0]?.attributes;
    return { ok: !!sol, priceUsd: sol ? Number(sol.price_usd) : null };
  },
};

// A wallet's balances, named by their onchain tickers (CoinGecko's can be out of date).
async function walletBalances(owner, also, opts) {
  const list = await balances(owner, also, opts);
  const meta = await onchainMeta(list.slice(1).map((b) => b.mint)).catch(() => ({}));
  for (const b of list) if (meta[b.mint]?.symbol) { b.symbol = meta[b.mint].symbol; b.name = meta[b.mint].name || b.name; }
  return list;
}

// The trade panel's chart: closing prices, oldest first, from CoinGecko's candles.
const RANGES = { "1H": ["minute", 1, 60], "1D": ["minute", 15, 96], "1W": ["hour", 1, 168], "1M": ["hour", 4, 180] };
async function chart(pool, token, range) {
  const [tf, agg, limit] = RANGES[range] || RANGES["1D"];
  const res = await poolOhlcv(pool, tf, agg, limit, token || "base");
  const list = res?.data?.attributes?.ohlcv_list || [];
  return list.map(([t, , , , close]) => [t * 1000, Number(close)]).filter(([, p]) => p > 0).sort((a, b) => a[0] - b[0]);
}

// Messages that only Mintsight's toolbar menu, side panel and settings may send, never a
// content script on x.com: anything that unlocks, shows or deletes the wallet's key.
const OWN_PAGES_ONLY = new Set(["burnerCreate", "burnerUnlock", "burnerLock", "burnerExport", "burnerRemove", "clipboardWipeLater", "clipboardWiped"]);

// The first report a page asks for (often a prefetch while scrolling) starts loading the
// market-wide tag lists, so they're ready by the time a card opens.
let warmed = false;
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only Mintsight's own pages and content scripts (no other extension, no web page).
  if (sender.id !== chrome.runtime.id) return false;
  const handler = Object.hasOwn(handlers, msg?.type) ? handlers[msg.type] : null;
  if (!handler) return false;
  if (OWN_PAGES_ONLY.has(msg.type) && (sender.tab || !String(sender.url || "").startsWith(chrome.runtime.getURL("")))) return false;
  if (!warmed && msg.type === "report") { warmed = true; warmTags().catch(() => {}); }
  refreshRemote().catch(() => {});
  Promise.resolve()
    .then(() => globalThis.MS_remoteReady)
    .then(() => {
      // Turned off by Mintsight's admin (remote.js). Exporting or removing the Mintsight
      // wallet is never turned off, so its funds can always be taken out.
      if (turnedOff(msg.type)) throw Object.assign(new Error("Mintsight has turned this off for now."), { code: "disabled" });
      if (msg.type === "executeSwap" || msg.type === "burnerSwap") {
        forgetBalances();
        return Promise.resolve(handler(msg)).finally(forgetBalances);
      }
      return memoized(msg, () => handler(msg));
    })
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, code: err?.code || "error", error: String(err?.message || err) }));
  return true;
});

// The signing page (mintsight.fun/sign, src/content/signer.js) says a connect or a swap is
// over: close its window a moment later, so the user can read the result first. Only a
// pop-up window holding that page alone, so a normal browser tab is never closed.
// The signing window closes itself once its connect or swap is over (signerwin.js).
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id !== chrome.runtime.id || msg?.type !== "signerDone") return false;
  setTimeout(() => closeSigner(sender).catch(() => {}), 1500);
  return false;
});

// The toolbar icon opens Mintsight in one place: the pop-up or the side panel, whichever
// was used last (storage.local "surface", set by the switch button in popup.js).
async function applySurface() {
  const { surface } = await chrome.storage.local.get("surface").catch(() => ({}));
  const inPanel = surface === "panel" && !!chrome.sidePanel;
  await chrome.action.setPopup({ popup: inPanel ? "" : "src/popup/popup.html" }).catch(() => {});
  await chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: inPanel }).catch(() => {});
}

chrome.runtime.onStartup.addListener(() => { refreshRemote(true).catch(() => {}); applySurface(); });
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  refreshRemote(true).catch(() => {});
  applySurface();
  // Older versions stored editable links and referral codes; links are built in now.
  chrome.storage.sync.remove(["tradePlatforms", "jupReferralAccount", "jupReferralFeeBps"]).catch(() => {});
  if (reason === "install" && !(await hasKey())) chrome.runtime.openOptionsPage();
});

// X only allows images from its own servers (and data: URLs), so token logos
// are fetched here and handed to the page as data URLs.
const IMAGE_HOSTS = ["coin-images.coingecko.com", "assets.geckoterminal.com", "abs.twimg.com"];
const imageCache = new Map();

// What the bytes are, when the server doesn't say (S3 often sends octet-stream).
function sniff(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
  if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(new TextDecoder().decode(b.subarray(0, 200)))) return "image/svg+xml";
  return null;
}

async function imageAsDataUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || !(IMAGE_HOSTS.includes(url.hostname) || (await mayFetch(url.href)))) throw new Error("Image host not allowed");
  if (imageCache.has(url.href)) return imageCache.get(url.href);
  const res = await fetch(url.href, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error("Image not found");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > 1_000_000) throw new Error("Image too large");
  let type = (res.headers.get("content-type") || "").split(";")[0].trim();
  if (!type.startsWith("image/")) type = sniff(bytes);
  if (!type) throw new Error("Not an image");
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const dataUrl = `data:${type};base64,${btoa(bin)}`;
  if (imageCache.size > 200) imageCache.delete(imageCache.keys().next().value);
  imageCache.set(url.href, dataUrl);
  return dataUrl;
}

// A token's logo: the one in its onchain metadata when Mintsight can read it,
// otherwise CoinGecko's.
async function tokenLogo(mint, fallback) {
  for (const url of await metadataLogoUrls(mint)) {
    try { return await imageAsDataUrl(url); } catch {}
  }
  return fallback ? imageAsDataUrl(fallback) : null;
}
