// Direct reads from Solana, independent of CoinGecko: the mint account itself
// (who can still mint or freeze, which token program, Token-2022 extensions)
// and the largest token accounts.

const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

// Token-2022 extensions worth warning about, in plain words.
const RISKY_EXTENSIONS = {
  permanentDelegate: "A permanent delegate can move or burn anyone's tokens.",
  transferFeeConfig: "Every transfer pays a fee to the token's creator.",
  transferHook: "Every transfer runs the creator's own program, which can block sells.",
  defaultAccountState: "New holder accounts can start frozen.",
  nonTransferable: "The token can't be transferred.",
  pausableConfig: "The creator can pause all transfers.",
};

import { proxyUrl, proxyFetch } from "./proxy.js";
import { tokensMulti } from "./coingecko.js";

const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

let id = 0;
// A user's own RPC is used directly. Otherwise calls go through Mintsight's proxy and
// its private RPC, or to the public endpoint when no proxy is set up.
export async function rpc(method, params) {
  const { rpcUrl } = await chrome.storage.sync.get({ rpcUrl: PUBLIC_RPC });
  const viaProxy = (!rpcUrl || rpcUrl === PUBLIC_RPC) && !!proxyUrl();
  const init = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  };
  let res = await (viaProxy ? proxyFetch("/rpc", init) : fetch(rpcUrl || PUBLIC_RPC, init));
  // The proxy said no (this browser's allowance, or everyone's): these are public reads,
  // so Solana's public endpoint answers instead.
  let wait = null;
  if (viaProxy && (res.status === 429 || res.status >= 500)) {
    wait = Number(res.headers.get("retry-after")) || null;
    res = await fetch(PUBLIC_RPC, init).catch(() => res);
  }
  if (res.status === 429) {
    const secs = wait || Number(res.headers.get("retry-after")) || null;
    const when = secs && secs < 60 ? `in ${secs} second${secs === 1 ? "" : "s"}` : "in a minute";
    throw Object.assign(new Error(viaProxy
      ? `Too many Solana reads right now, from Mintsight and Solana's public server. Try again ${when}, or add your own RPC URL in settings.`
      : "The Solana RPC is rate limiting requests. Set your own RPC URL in settings."), { code: "rate_limited", retryAfter: secs });
  }
  if (!res.ok) throw new Error(`The Solana RPC returned an error (${res.status}).`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || "Solana RPC error");
  return json.result;
}

export async function mintCheck(mint) {
  const [acct, largest] = await Promise.allSettled([
    rpc("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }]),
    rpc("getTokenLargestAccounts", [mint, { commitment: "confirmed" }]),
  ]);
  if (acct.status === "rejected") throw acct.reason;

  const value = acct.value?.value;
  const parsed = value?.data?.parsed;
  if (!parsed || parsed.type !== "mint") return { isMint: false };
  const info = parsed.info;
  const supply = Number(info.supply) / 10 ** info.decimals;

  const extensions = (info.extensions || []).map((e) => e.extension);
  const warnings = extensions.filter((e) => RISKY_EXTENSIONS[e]).map((e) => RISKY_EXTENSIONS[e]);

  let top10Pct = null;
  if (largest.status === "fulfilled" && supply > 0) {
    const top = (largest.value?.value || []).slice(0, 10);
    top10Pct = (top.reduce((s, a) => s + Number(a.uiAmount || 0), 0) / supply) * 100;
  }

  return {
    isMint: true,
    program: value.owner === TOKEN_2022 ? "Token-2022" : "SPL Token",
    mintAuthority: info.mintAuthority || null,
    freezeAuthority: info.freezeAuthority || null,
    supply,
    decimals: info.decimals,
    warnings,
    top10AccountsPct: top10Pct, // largest token accounts, which include pool and bonding-curve vaults
  };
}

// ---- a connected wallet's balances ------------------------------------------------
// What the wallet can pay with on the card's Buy panel: SOL and its tokens, priced by
// CoinGecko, largest first. Balances are public onchain data; reading them needs no
// approval from the wallet.
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SOL = "So11111111111111111111111111111111111111112";
const STABLES = ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]; // USDC, USDT
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// `also`: a mint whose balance is wanted whatever it's worth (the token on the card, to sell).
// `all`: every holding CoinGecko can price, largest first (the popup's positions); `first`
// lists mints to price before the others (tokens bought through Mintsight).
export async function balances(owner, also, { all = false, first = [] } = {}) {
  if (!ADDR.test(owner || "")) throw new Error("Not a wallet address.");
  if (also != null && !ADDR.test(also)) also = null;
  const parsed = { encoding: "jsonParsed", commitment: "confirmed" };
  const [lamports, spl, t22] = await Promise.all([
    rpc("getBalance", [owner, { commitment: "confirmed" }]),
    rpc("getTokenAccountsByOwner", [owner, { programId: TOKEN_PROGRAM }, parsed]),
    rpc("getTokenAccountsByOwner", [owner, { programId: TOKEN_2022 }, parsed]).catch(() => ({ value: [] })),
  ]);

  // One row per mint (a wallet can hold a mint in several accounts).
  const byMint = new Map();
  for (const a of [...(spl?.value || []), ...(t22?.value || [])]) {
    const info = a.account?.data?.parsed?.info;
    const amt = info?.tokenAmount;
    if (!info?.mint || !amt || amt.amount === "0" || info.state === "frozen") continue;
    const row = byMint.get(info.mint) || { mint: info.mint, raw: 0n, decimals: amt.decimals };
    row.raw += BigInt(amt.amount);
    byMint.set(info.mint, row);
  }
  byMint.delete(SOL); // wrapped SOL: Jupiter spends native SOL
  const solRaw = BigInt(lamports?.value ?? 0);

  // Price the stablecoins and the largest holdings (CoinGecko takes 30 a call).
  const rows = [...byMint.values()];
  const ui = (r) => Number(r.raw) / 10 ** r.decimals;
  rows.sort((a, b) => (STABLES.includes(b.mint) - STABLES.includes(a.mint)) || ui(b) - ui(a));
  const wanted = byMint.get(also);
  const firstHeld = first.filter((m) => ADDR.test(m) && byMint.has(m));
  const toPrice = [...new Set([SOL, ...(wanted ? [also] : []), ...firstHeld, ...rows.slice(0, 29).map((r) => r.mint)])].slice(0, 30);
  const res = await tokensMulti(toPrice).catch(() => null);
  const meta = new Map((res?.data || []).map((t) => [t.attributes.address, t.attributes]));

  const out = [];
  const add = (mint, raw, decimals, fallback) => {
    const m = meta.get(mint) || {};
    const amount = Number(raw) / 10 ** decimals;
    const price = Number(m.price_usd) || null;
    // CoinGecko's logo, for tokens whose onchain metadata has none (SOL, USDC and other
    // early tokens have metadata without a URI). The onchain logo still wins when there is one.
    const image = typeof m.image_url === "string" && m.image_url.startsWith("https://") && !/missing/.test(m.image_url) ? m.image_url : null;
    out.push({ mint, raw: raw.toString(), decimals, amount, symbol: m.symbol || fallback, name: m.name || fallback, image, usd: price ? amount * price : null, priceUsd: price });
  };
  add(SOL, solRaw, 9, "SOL"); // always offered, even at 0
  for (const r of rows) if (meta.has(r.mint)) add(r.mint, r.raw, r.decimals, null);
  if (all) return out.filter((b) => b.mint === SOL || (b.usd || 0) >= 0.01).sort((a, b) => (b.usd || 0) - (a.usd || 0));
  const [sol, ...rest] = out;
  // Tokens worth under a dollar aren't worth offering.
  const list = [sol, ...rest.filter((b) => (b.usd || 0) >= 1 && b.mint !== also).sort((a, b) => b.usd - a.usd).slice(0, 8)];
  // The card's token, if held, goes last and is marked: it can be sold, not paid with.
  if (also && also !== SOL) {
    const row = out.find((b) => b.mint === also);
    if (row) list.push({ ...row, held: true });
    else if (wanted) list.push({ mint: also, raw: wanted.raw.toString(), decimals: wanted.decimals, amount: Number(wanted.raw) / 10 ** wanted.decimals, symbol: null, name: null, usd: null, priceUsd: null, held: true });
    else list.push({ mint: also, raw: "0", decimals: null, amount: 0, symbol: null, name: null, usd: 0, priceUsd: null, held: true });
  }
  return list;
}
