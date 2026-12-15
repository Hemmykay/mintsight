# Mintsight

Which Solana token came first, who launched it, and where. Right from posts on X.

**Web app:** [app.mintsight.fun](https://app.mintsight.fun) · **Site:** [mintsight.fun](https://mintsight.fun)

Mintsight is a Chrome extension that highlights the Solana tokens in posts on X (cashtags and contract addresses). Hover one to see whether it's the original or a copy, every token sharing the ticker in launch order, who launched it, safety checks from Solana and RugCheck, and buy it with your own wallet. Token data comes from the CoinGecko API (onchain endpoints); swaps go through Jupiter.

| Hover a ticker on X | Every token with the name, oldest first |
| --- | --- |
| ![The Mintsight card on a post on X: dogwifhat is the original, first of 4 tokens with this name](screenshots/1-card-on-x.jpg) | ![The Copies tab: dogwifhat first, then three later tokens with their liquidity](screenshots/2-copies.jpg) |
| **Safety checks on a copy** | **The web app at app.mintsight.fun** |
| ![The Safety tab on a 21-hour-old copy: 3 risks, including $60 of liquidity](screenshots/3-safety.jpg) | ![The web app home page: new launches, trending and movers](screenshots/4-web-app.jpg) |

## Setup

No API key is needed: Mintsight's data proxy (`proxy/`, live at api.mintsight.fun) holds the keys as Cloudflare Worker secrets.

**Web app:** open [app.mintsight.fun](https://app.mintsight.fun). Nothing to install.

**Chrome extension:**

1. Clone this repo, or download it as a ZIP and unzip it.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the repo folder (the one with `manifest.json`).
3. Open [x.com](https://x.com), search a Solana ticker such as `$WIF`, and hover the highlighted ticker or contract address.
4. Optional: in the extension's Options, add your own CoinGecko API key and click **Test connection**. `.env.example` lists the settings for reference; never commit a real key.

Buying is optional and uses your own wallet (Phantom, Solflare, Backpack); every swap is approved in the wallet.

## How CoinGecko API is used

CoinGecko's onchain API, on the `solana` network, is the core of the product:

- **Finding the tokens:** `search/pools` finds every pool for a ticker; the pools are grouped by token to build the lineup.
- **The data on the card:**
  - `tokens/multi` gives price, market cap, liquidity, volume and launchpad details for every candidate in one call, and confirms that a pasted address is a real token.
  - `tokens/{address}/pools` dates each token's first pool. That date orders the lineup and times graduation from a launchpad's bonding curve.
  - `tokens/{address}/info` gives the deployer and its holding, holders, top-10 share, mint and freeze authority, the honeypot flag and socials.
  - `pools/{address}/ohlcv` draws the price chart.
- **Tags and feeds:** `trending_pools`, `pools/megafilter` (gainers and losers) and `coins/markets` power the Trending, Top gainer and Major tags and the web app's Trending and Movers lists.
- **Price check:** before a swap, Jupiter's quote is checked against CoinGecko's price.

Every card, panel and page shows "Powered by CoinGecko API", linked, as CoinGecko's attribution guide asks. The proxy (`proxy/`) holds the key, caches answers and keeps calls within the rate limit, so users need no key.

## How Solana is used

- **Onchain checks:** the mint account is read straight from Solana RPC: live mint and freeze authority, SPL Token or Token-2022, and risky Token-2022 extensions (permanent delegate, transfer fee, transfer hook, pausable).
- **Onchain names:** names and tickers come from Metaplex metadata or the Token-2022 metadata extension, so a renamed token is still matched by its real ticker.
- **Wallets and swaps:**
  - Phantom, Solflare, Backpack or any Wallet Standard wallet connects on X, in the side panel or in the web app. You approve every swap in your wallet.
  - Or create a Mintsight wallet inside the extension, which signs checked swaps without a wallet pop-up.
  - Jupiter builds the swap, and Mintsight checks that the transaction is exactly the swap you asked for before it is signed. The result links to Solscan.
- **Balances:** SOL, SPL and Token-2022 balances are read to pay with any token and to sell a share of a holding.
- **Launch analysis:** Solana launchpads (pump.fun, LetsBonk, Bags, Believe, Meteora and others) and their bonding-curve graduation.

## Built during the hackathon

Mintsight is a new project: everything in this repo was built from 3 Dec 2026 for the CoinGecko × Superteam Long Tail hackathon.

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
