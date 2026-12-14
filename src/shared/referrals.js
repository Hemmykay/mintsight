// Trade links and Mintsight's own referral codes. These are built into the extension:
// users choose which platforms to show and which is the main button, but every link
// carries Mintsight's referral, never one the user types. Loaded as a classic script
// (content script, settings page, toolbar menu) and imported by the background worker.
//
// To start earning on a platform, put Mintsight's code or wallet in REFERRALS below.
// An empty value just means the link opens without a referral.
globalThis.MS_REFERRALS = {
  // GMGN: the referral code from gmgn.ai (Profile → Referral). Token links become
  // gmgn.ai/sol/token/{code}_{mint}; checked Dec 2026: the token page opens and GMGN
  // saves the code as the visitor's invite code.
  gmgn: "8D9XrseS",
  // Raydium: the Solana wallet that receives the 1% referral fee on swaps made from the
  // link, added on top of the trade. Same format as Raydium's own share button
  // (swap/?inputMint=sol&outputMint={mint}&referrer={wallet}). Mintsight's admin wallet.
  raydium: "2iLgYWV2uQPo6xxN5uEZCyqpKX8Gw3StmPJKJDooUsCL",
  // Jupiter: the referral account created at referral.jup.ag, used for buys made from
  // the card through Jupiter's Swap API. jup.ag's own swap page takes no referral link.
  jupiterAccount: "HProK4WVQQ34hwZsCiESWdqAu6bPJUiMdewJLt6j1J84",
  jupiterFeeBps: 50, // 0.5%: Jupiter accepts 50 to 255
  // Axiom: Mintsight's Axiom handle (without @). Axiom pays on trades by people who sign
  // up through the link. The button stays hidden until a handle is set.
  axiom: "",
};

// Switches Mintsight's admin can change for every install (site/public/admin.html,
// served by the proxy's /v1/config). Off means that part of Mintsight is hidden or refused.
const MS_PLATFORM_IDS = ["jupiter", "raydium", "gmgn", "axiom"];
const MS_FEATURE_IDS = ["trade", "launches", "bundles", "mintsightWallet"];
const allOn = (ids) => Object.fromEntries(ids.map((k) => [k, true]));
globalThis.MS_FLAGS = { platforms: allOn(MS_PLATFORM_IDS), features: allOn(MS_FEATURE_IDS) };
// The Mintsight wallet's settings. clipboardSeconds: an exported key is wiped from the
// clipboard this long after it's copied (10 to 300).
globalThis.MS_WALLET = { clipboardSeconds: 30 };
// Built in, so the admin's settings can always be undone by turning them off.
const MS_BUILT_IN = { ...globalThis.MS_REFERRALS };
const MS_WALLET_BUILT_IN = { ...globalThis.MS_WALLET };

// The admin's settings, checked again here: the proxy is trusted for data, not to say
// where fees go beyond what Jupiter itself allows. Anything unexpected is ignored and
// the built-in values stay. Settings added later (Axiom, the wallet section) may be
// missing from an older saved config: they keep their built-in values. Returns true
// when applied.
globalThis.MS_applyRemote = (saved) => {
  const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const c = saved?.config;
  const bools = (o, keys) => o && keys.every((k) => typeof o[k] === "boolean");
  const r = c?.referrals;
  const secs = c?.wallet?.clipboardSeconds;
  const fine = saved?.updatedAt && r && bools(c.platforms, ["jupiter", "raydium", "gmgn"])
    && bools(c.features, MS_FEATURE_IDS)
    && (r.jupiterAccount === "" || ADDR.test(r.jupiterAccount))
    && Number.isInteger(r.jupiterFeeBps) && (r.jupiterFeeBps === 0 || (r.jupiterFeeBps >= 50 && r.jupiterFeeBps <= 255))
    && (r.raydium === "" || ADDR.test(r.raydium))
    && typeof r.gmgn === "string" && /^[A-Za-z0-9_-]{0,32}$/.test(r.gmgn)
    && (r.axiom === undefined || (typeof r.axiom === "string" && /^[A-Za-z0-9_]{0,32}$/.test(r.axiom)))
    && (c.platforms.axiom === undefined || typeof c.platforms.axiom === "boolean")
    && (secs === undefined || (Number.isInteger(secs) && secs >= 10 && secs <= 300));
  if (!fine) {
    Object.assign(globalThis.MS_REFERRALS, MS_BUILT_IN);
    Object.assign(globalThis.MS_WALLET, MS_WALLET_BUILT_IN);
    globalThis.MS_FLAGS.platforms = allOn(MS_PLATFORM_IDS);
    globalThis.MS_FLAGS.features = allOn(MS_FEATURE_IDS);
    return false;
  }
  Object.assign(globalThis.MS_REFERRALS, { jupiterAccount: r.jupiterAccount, jupiterFeeBps: r.jupiterFeeBps, gmgn: r.gmgn, raydium: r.raydium, axiom: r.axiom ?? MS_BUILT_IN.axiom });
  Object.assign(globalThis.MS_WALLET, { clipboardSeconds: secs ?? MS_WALLET_BUILT_IN.clipboardSeconds });
  globalThis.MS_FLAGS.platforms = Object.fromEntries(MS_PLATFORM_IDS.map((k) => [k, c.platforms[k] !== false]));
  globalThis.MS_FLAGS.features = { ...c.features };
  return true;
};
// The background worker fetches the settings (src/bg/remote.js) into storage; every page
// applies them from there, now and whenever they change.
if (globalThis.chrome?.storage?.local) {
  globalThis.MS_remoteReady = chrome.storage.local.get({ remoteConfig: null }).then(({ remoteConfig }) => globalThis.MS_applyRemote(remoteConfig)).catch(() => {});
  chrome.storage.onChanged?.addListener((ch, area) => { if (area === "local" && ch.remoteConfig) globalThis.MS_applyRemote(ch.remoteConfig.newValue); });
}

(() => {
const SOL = "So11111111111111111111111111111111111111112";
const enc = encodeURIComponent;

// Every platform Mintsight can open. link(t) gets { mint, launchpad } and returns the
// URL, or null when this platform can't open the token. ready: false = not offered yet.
globalThis.MS_PLATFORMS = [
  { id: "jupiter", name: "Jupiter", ready: true,
    link: (t) => `https://jup.ag/swap?sell=${SOL}&buy=${enc(t.mint)}` },
  { id: "raydium", name: "Raydium", ready: true,
    link: (t) => `https://raydium.io/swap/?inputMint=sol&outputMint=${enc(t.mint)}${MS_REFERRALS.raydium ? `&referrer=${enc(MS_REFERRALS.raydium)}` : ""}` },
  { id: "gmgn", name: "GMGN", ready: true,
    link: (t) => `https://gmgn.ai/sol/token/${MS_REFERRALS.gmgn ? `${enc(MS_REFERRALS.gmgn)}_` : ""}${enc(t.mint)}` },
  // Offered only once Mintsight's Axiom handle is set. The link format,
  // axiom.trade/t/{mint}/@{handle}, is as seen shared in the wild, not from Axiom's docs:
  // open one by hand when the handle is first set.
  { id: "axiom", name: "Axiom", get ready() { return !!MS_REFERRALS.axiom; },
    link: (t) => (MS_REFERRALS.axiom ? `https://axiom.trade/t/${enc(t.mint)}/@${enc(MS_REFERRALS.axiom)}` : null) },
];

// The platforms to show for a token, main button first. Users only pick which
// platforms are on (settings.tradeOn) and the main one (settings.tradeDefault).
globalThis.MS_tradeLinks = (settings, token) => {
  const on = settings.tradeOn || {};
  const list = MS_PLATFORMS
    .filter((p) => p.ready && on[p.id] !== false && globalThis.MS_FLAGS?.platforms?.[p.id] !== false)
    .map((p) => ({ id: p.id, name: p.name, url: p.link(token) }))
    .filter((p) => p.url);
  const main = list.find((p) => p.id === settings.tradeDefault) || list[0];
  return main ? [main, ...list.filter((p) => p !== main)] : [];
};
})();
