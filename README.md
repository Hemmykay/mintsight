# Mintsight

Which Solana token came first, who launched it, and where. Right from posts on X.

**Web app:** [app.mintsight.fun](https://app.mintsight.fun) · **Site:** [mintsight.fun](https://mintsight.fun)

Mintsight is a Chrome extension that highlights the Solana tokens in posts on X (cashtags and contract addresses). Hover one to see whether it's the original or a copy, every token sharing the ticker in launch order, who launched it, safety checks from Solana and RugCheck, and buy it with your own wallet. Token data comes from the CoinGecko API (onchain endpoints); swaps go through Jupiter.

## Setup

No API key is needed: Mintsight's data proxy (`proxy/`, live at api.mintsight.fun) holds the keys as Cloudflare Worker secrets.

**Web app:** open [app.mintsight.fun](https://app.mintsight.fun). Nothing to install.

**Chrome extension:**

1. Clone this repo, or download it as a ZIP and unzip it.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the repo folder (the one with `manifest.json`).
3. Open [x.com](https://x.com), search a Solana ticker such as `$WIF`, and hover the highlighted ticker or contract address.
4. Optional: in the extension's Options, add your own CoinGecko API key and click **Test connection**.

Buying is optional and uses your own wallet (Phantom, Solflare, Backpack); every swap is approved in the wallet.

## Deploy your own

- **Proxy** (`proxy/`): `npm ci`, `npx wrangler login`, then `npx wrangler secret put CG_API_KEY`, `RPC_URL` and optionally `RUGCHECK_API_KEY`, then `npx wrangler deploy`. Put its address in `MS_PROXY.url` in `src/shared/defaults.js` and in `host_permissions` in `manifest.json`.
- **Web app** (`app/`): `node app/build.mjs`, then `npx wrangler deploy` in `app/`.
- **Site** (`site/`): `npx wrangler deploy` in `site/`.

Keys are only ever set with `wrangler secret put`, never in a file.

## Layout

```
manifest.json   Chrome extension manifest (MV3)
src/            the extension: background worker, content script on X, popup, options
app/            the web app at app.mintsight.fun
site/           mintsight.fun: landing page, privacy, admin and signing pages
proxy/          the data proxy (Cloudflare Worker): CoinGecko, Solana RPC, RugCheck, StonkFun
```
