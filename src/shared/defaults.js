// Default settings, shared by the background worker (imported as a module),
// the content script and the settings page (loaded as classic scripts).
globalThis.MS_DEFAULTS = {
  // CoinGecko API. "pro" covers the paid plans (Analyst, Lite, Pro): pro-api.coingecko.com.
  // "demo" is the free Demo plan: api.coingecko.com.
  cgApiKey: "",
  cgPlan: "pro",

  // Solana JSON-RPC endpoint used for the onchain mint check.
  rpcUrl: "https://api.mainnet-beta.solana.com",

  enabled: true,        // the toolbar menu's on/off switch
  hoverDelay: 300,      // ms the pointer rests on a token before the card opens
  highlight: true, replaceAddresses: true,      // highlight tokens found in posts on X
  replaceXCard: true,   // stop X's own cashtag card so the two don't overlap

  // "Trade on" buttons. Links and referral codes are built in (src/shared/referrals.js);
  // users only choose which platforms show and which one is the main button.
  tradeDefault: "jupiter",
  walletBuy: true, // "Buy" with the user's own wallet in the card's Trade tab
  openTrade: false, // every post naming a Solana token shows the trade panel under it, unhovered
  tradeOn: { jupiter: true, raydium: true, gmgn: true, axiom: true },

  // Buying from the card (Jupiter Swap V2). Mintsight's referral account and fee are
  // built in (src/shared/referrals.js).
  jupApiKey: "",            // optional; without one Jupiter allows 30 requests a minute
  // The amount buttons in the trade panel and card, set in Mintsight's settings.
  buyPresetsSol: [0.1, 0.5, 1], // paying with SOL
  buyPresetsUsd: [5, 10, 25],   // paying with a stablecoin, in dollars
  sellPresetsPct: [25, 50, 100], // selling, in percent of what you hold (100 shows as Max)
  slippageBps: 0,           // 0 = Auto: Jupiter estimates slippage for each trade
  jitoTipSol: 0,            // 0 = Auto: Jupiter sets the priority fee and lands the trade
};

// Mintsight's data proxy (proxy/). Users without their own CoinGecko key or
// RPC go through it. Empty until the proxy is deployed; then put its URL here and add
// it to host_permissions in manifest.json. plan: the CoinGecko plan of the proxy's key.
// `fallback` is the Worker's own address, used while api.mintsight.fun can't be reached.
globalThis.MS_PROXY = { url: "https://api.mintsight.fun", fallback: "https://mintsight-proxy.mintsight-proxy.workers.dev", plan: "pro" };
globalThis.MS_SITE = "https://mintsight.fun";

globalThis.MS_SOL_MINT = "So11111111111111111111111111111111111111112";
