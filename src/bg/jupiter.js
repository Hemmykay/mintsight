// Buying from the card, through Jupiter's Swap API (v2, keyless tier):
//   1. order:   a quote for SOL → token; with the user's wallet as `taker`, it also
//               carries the unsigned swap transaction.
//   2. the user's wallet signs it: a browser wallet (src/content/wallet.js), or the
//      Mintsight wallet kept in this browser (burner.js), which signs only checked swaps.
//   3. execute: Jupiter submits the signed transaction and reports how it landed.
// Docs: developers.jup.ag/docs/swap/order-and-execute
import "../shared/referrals.js";
import "../shared/appsync.js";

const BASE = "https://api.jup.ag/swap/v2";
const SOL = "So11111111111111111111111111111111111111112";
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_LAMPORTS = 1000 * 1e9; // a guard against typos, not a trading limit

async function call(path, init) {
  let res;
  try {
    res = await fetch(`${BASE}${path}`, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error("Jupiter didn't answer in time. Try again.");
  }
  let body = null;
  try { body = await res.json(); } catch {}
  if (res.status === 429) throw new Error("Jupiter is busy. Try again in a few seconds.");
  if (!res.ok) {
    const why = String(body?.error || body?.errorMessage || "");
    throw new Error(/insufficient/i.test(why) ? "This wallet doesn't have enough SOL for this buy and its network fees." : why || `Jupiter returned an error (${res.status}).`);
  }
  return body;
}

// A buy quote. Without `taker` it's a price only; with it, the transaction to sign.
// It pays with SOL (`lamports`), or with any token the wallet holds (`inputMint` and
// `amount`, in the token's smallest units).
export async function buyOrder({ mint, lamports, inputMint, amount: rawAmount, taker }) {
  if (!ADDR.test(mint || "")) throw new Error("Not a token address.");
  const input = inputMint || SOL;
  if (!ADDR.test(input)) throw new Error("Not a token to pay with.");
  if (input === mint) throw new Error("That's the token you're buying. Pay with something else.");
  let amount;
  if (input === SOL) {
    amount = String(Math.round(Number(rawAmount ?? lamports)));
    if (!(Number(amount) > 0 && Number(amount) <= MAX_LAMPORTS)) throw new Error("Enter an amount of SOL.");
  } else {
    amount = String(rawAmount ?? "");
    if (!/^[1-9]\d{0,30}$/.test(amount)) throw new Error("Enter an amount to pay.");
  }
  if (taker && !ADDR.test(taker)) throw new Error("Not a wallet address.");
  const q = new URLSearchParams({ inputMint: input, outputMint: mint, amount });
  if (taker) q.set("taker", taker);
  // Mintsight's referral, when one is set up (referrals.js). Never the user's.
  const ref = globalThis.MS_REFERRALS || {};
  if (ref.jupiterAccount && ref.jupiterFeeBps >= 50 && ref.jupiterFeeBps <= 255) {
    q.set("referralAccount", ref.jupiterAccount);
    q.set("referralFee", String(ref.jupiterFeeBps));
  }
  // Slippage and the Jito tip from the trade settings. Left out (Auto), Jupiter estimates the
  // slippage for this trade and sets the priority fee itself, then lands it (/execute).
  const { slippageBps, tip } = await tradeSettings();
  if (slippageBps) q.set("slippageBps", String(slippageBps));
  if (tip) { q.set("jitoTipLamports", String(tip)); q.set("broadcastFeeType", "exactFee"); }
  const o = await call(`/order?${q}`);
  if (taker && o.transaction) await checkOrder(o, { taker, amount, slippageBps });
  if (taker && !o.transaction) {
    const why = String(o.errorMessage || o.error || "");
    if (/insufficient/i.test(why)) throw new Error(input === SOL ? "This wallet doesn't have enough SOL for this buy and its network fees." : "This wallet doesn't have enough of that token, or enough SOL for network fees.");
    throw new Error(why || (o.errorCode ? `Jupiter couldn't build this swap (${o.errorCode}). The wallet may not have enough SOL.` : "Jupiter found no route for this token."));
  }
  return {
    requestId: o.requestId,
    transaction: o.transaction || null,
    inAmount: o.inAmount,
    outAmount: o.outAmount,
    inUsd: Number(o.inUsdValue) || null,
    outUsd: Number(o.outUsdValue) || null,
    priceImpactPct: o.priceImpact != null ? Number(o.priceImpact) : o.priceImpactPct != null ? Number(o.priceImpactPct) * 100 : null,
    slippageBps: o.slippageBps ?? null,
    priorityFeeLamports: o.prioritizationFeeLamports ?? null,
    tipLamports: tip || null,
    feeBps: o.feeBps ?? null,
    router: o.router || null,
    route: (o.routePlan || []).map((r) => r.swapInfo?.label).filter(Boolean),
  };
}

// The user's slippage (basis points) and Jito tip (lamports); 0 for Auto. Values that
// aren't allowed (src/shared/appsync.js) count as Auto.
export async function tradeSettings() {
  const S = globalThis.MS_APPSYNC;
  const s = await chrome.storage?.sync?.get({ slippageBps: 0, jitoTipSol: 0 }).catch(() => ({})) || {};
  const slippageBps = S.clean("slippageBps", s.slippageBps) || 0;
  const tipSol = S.clean("jitoTipSol", s.jitoTipSol) || 0;
  return { slippageBps, tip: Math.round(tipSol * 1e9) };
}

// ---- checks on the transaction itself ------------------------------------------------
// Before the wallet sees it: the swap Jupiter built is signed by this wallet and spends
// what the user asked. Before it's sent: the signed transaction is exactly that swap,
// unchanged, with the wallet's signature on it. Anything else is refused, whoever sent it.
// Each swap's message is kept in session storage (not readable by content scripts or
// pages, and kept if the service worker restarts while the user is in their wallet).

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b) break; out = "1" + out; }
  return out;
}
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toB64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

// Solana's compact-u16 length prefix.
function shortvec(bytes, at) {
  let n = 0, size = 0;
  for (;;) {
    const b = bytes[at + size];
    if (b === undefined || size > 2) throw new Error("bad length");
    n |= (b & 0x7f) << (7 * size);
    size++;
    if (!(b & 0x80)) return [n, size];
  }
}

// { signatures, message, signers } of a wire-format transaction (legacy or v0): signers
// are the accounts that must sign, the fee payer first.
export function decodeTx(b64) {
  if (typeof b64 !== "string" || b64.length > 20_000) throw new Error("too large");
  const bytes = fromB64(b64);
  const [count, s1] = shortvec(bytes, 0);
  const msgAt = s1 + count * 64;
  if (count < 1 || count > 12 || msgAt >= bytes.length) throw new Error("bad signatures");
  const signatures = [];
  for (let i = 0; i < count; i++) signatures.push(bytes.subarray(s1 + i * 64, s1 + (i + 1) * 64));
  const message = bytes.subarray(msgAt);
  let at = message[0] & 0x80 ? 1 : 0; // versioned message prefix
  const required = message[at];
  at += 3; // header: signatures required, read-only signed, read-only unsigned
  const [keys, s2] = shortvec(message, at);
  at += s2;
  if (required !== count || keys < required || at + 32 * required > message.length) throw new Error("bad message");
  const signers = [];
  for (let i = 0; i < required; i++) signers.push(base58(message.subarray(at + 32 * i, at + 32 * (i + 1))));
  return { signatures, message, signers };
}

// A message's parts, with every instruction's accounts written out as addresses, so two
// messages can be compared even when one has extra accounts (which shifts the indexes).
// Accounts loaded from a lookup table are written as "table#index".
export function parseMessage(message) {
  let at = 0;
  const v0 = !!(message[0] & 0x80);
  if (v0) at = 1;
  const header = { required: message[at], roSigned: message[at + 1], roUnsigned: message[at + 2] };
  at += 3;
  const key = () => { if (at + 32 > message.length) throw new Error("short"); const k = base58(message.subarray(at, at + 32)); at += 32; return k; };
  const vec = () => { const [n, size] = shortvec(message, at); at += size; return n; };
  const byte = () => { if (at >= message.length) throw new Error("short"); return message[at++]; };
  const keys = [];
  for (let i = vec(); i > 0; i--) keys.push(key());
  const blockhash = key();
  const raw = [];
  for (let i = vec(); i > 0; i--) {
    const program = byte();
    const accounts = [];
    for (let j = vec(); j > 0; j--) accounts.push(byte());
    const len = vec();
    if (at + len > message.length) throw new Error("short");
    raw.push({ program, accounts, data: toB64(message.subarray(at, at + len)) });
    at += len;
  }
  const lookups = [];
  if (v0) {
    for (let i = vec(); i > 0; i--) {
      const table = key();
      const writable = []; for (let j = vec(); j > 0; j--) writable.push(byte());
      const readonly = []; for (let j = vec(); j > 0; j--) readonly.push(byte());
      lookups.push({ table, writable, readonly });
    }
  }
  // Index -> address: the message's own keys, then every table's writable entries, then readonly ones.
  const loaded = [...lookups.flatMap((l) => l.writable.map((i) => `${l.table}#${i}`)), ...lookups.flatMap((l) => l.readonly.map((i) => `${l.table}#${i}`))];
  const addr = (i) => (i < keys.length ? keys[i] : loaded[i - keys.length] ?? `?${i}`);
  const instructions = raw.map((x) => ({ program: addr(x.program), accounts: x.accounts.map(addr), data: x.data }));
  return { v0, header, keys, signers: keys.slice(0, header.required), blockhash, instructions };
}

// Changes a wallet may make to a swap before signing it, which the user then approves in
// the wallet's own window: Phantom adds Lighthouse "guard" instructions (assertions that
// make the transaction fail if it would do something else) and may set the compute budget
// they need (docs.phantom.com/developer-powertools/lighthouse). Anything else changed,
// added, removed or reordered means it isn't the swap that was checked.
const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
export function sameSwap(approved, signed) {
  let a, b;
  try { a = parseMessage(approved); b = parseMessage(signed); } catch { return false; }
  if (a.blockhash !== b.blockhash || a.keys[0] !== b.keys[0]) return false; // same fee payer, same moment
  if (b.signers.some((s) => !a.signers.includes(s))) return false;           // no one else signs
  const core = (m, extra) => m.instructions.filter((i) => i.program !== COMPUTE_BUDGET && !(extra && i.program === LIGHTHOUSE));
  const x = core(a, false), y = core(b, true);
  if (x.length !== y.length) return false;
  return x.every((i, n) => i.program === y[n].program && i.data === y[n].data && i.accounts.length === y[n].accounts.length && i.accounts.every((k, m) => k === y[n].accounts[m]));
}

const PENDING_MS = 5 * 60_000;
const pendingKey = (requestId) => `swap:${requestId}`;

async function checkOrder(o, { taker, amount, slippageBps }) {
  let tx;
  try { tx = decodeTx(o.transaction); } catch { throw new Error("Jupiter sent a swap Mintsight couldn't read, so it wasn't shown to your wallet."); }
  // Your wallet must be a signer (Jupiter may pay the network fee itself on gasless swaps).
  if (!tx.signers.includes(taker)) throw new Error("This swap isn't for your wallet, so Mintsight stopped it.");
  if (o.inAmount != null && String(o.inAmount) !== String(amount)) throw new Error("This swap spends a different amount than you chose, so Mintsight stopped it.");
  if (typeof o.requestId !== "string" || !o.requestId || o.requestId.length > 200) throw new Error("Jupiter's answer was incomplete. Try again.");
  // The slippage you set, not more.
  if (slippageBps && o.slippageBps != null && Number(o.slippageBps) > slippageBps) throw new Error("This swap allows more slippage than you set, so Mintsight stopped it.");
  const store = chrome.storage?.session;
  if (!store) return;
  const now = Date.now();
  const all = await store.get(null);
  const old = Object.keys(all).filter((k) => k.startsWith("swap:") && now - (all[k]?.at || 0) > PENDING_MS);
  if (old.length) await store.remove(old);
  // The whole transaction too, for the Mintsight wallet (burner.js), which signs it here.
  await store.set({ [pendingKey(o.requestId)]: { at: now, taker, message: toB64(tx.message), tx: o.transaction } });
}

// A swap checked above and not sent yet, or null.
export async function pendingSwap(requestId) {
  const store = chrome.storage?.session;
  if (!store || typeof requestId !== "string") return null;
  const key = pendingKey(requestId);
  const saved = (await store.get(key))[key];
  return saved && Date.now() - saved.at <= PENDING_MS ? saved : null;
}

async function checkSigned(signedTransaction, requestId) {
  const store = chrome.storage?.session;
  if (!store) return;
  const key = pendingKey(requestId);
  const saved = (await store.get(key))[key];
  if (!saved || Date.now() - saved.at > PENDING_MS) throw new Error("This swap has expired. Start it again.");
  let tx;
  try { tx = decodeTx(signedTransaction); } catch { throw new Error("The wallet returned a transaction Mintsight couldn't read. Nothing was sent."); }
  // The same swap, byte for byte, or with only the guard instructions a wallet adds (sameSwap).
  if (toB64(tx.message) !== saved.message && !sameSwap(fromB64(saved.message), tx.message)) throw new Error("The signed transaction isn't the swap you approved. Nothing was sent.");
  const mine = tx.signers.indexOf(saved.taker);
  if (mine < 0 || tx.signatures[mine].every((b) => b === 0)) throw new Error("The wallet didn't sign this swap. Nothing was sent.");
  await store.remove(key); // one send per swap
}

export async function execute({ signedTransaction, requestId }) {
  if (typeof signedTransaction !== "string" || !signedTransaction || typeof requestId !== "string") throw new Error("Nothing to send.");
  await checkSigned(signedTransaction, requestId);
  const r = await call("/execute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ signedTransaction, requestId }),
  });
  return { ok: r.status === "Success", signature: r.signature || null, error: r.status === "Success" ? null : r.error || `The swap failed (code ${r.code}).`, outAmount: r.outputAmountResult || r.totalOutputAmount || null };
}

// Tokens whose current onchain symbol or name matches a query, from Jupiter's token
// list. CoinGecko's search matches pools by the ticker CoinGecko has on file, which can
// lag a rename; this finds the token under the ticker people actually use now.
const searchCache = new Map(); // query -> { at, promise }
export function searchTokens(query) {
  const key = String(query || "").trim().toUpperCase();
  if (!key) return Promise.resolve([]);
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.promise;
  // A failed search gives an empty list marked `failed`, and isn't kept.
  const failed = () => { searchCache.delete(key); return Object.assign([], { failed: true }); };
  const promise = fetch(`https://api.jup.ag/tokens/v2/search?query=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(8000) })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Jupiter ${r.status}`))))
    .then(toTokens)
    .catch(failed);
  if (searchCache.size > 300) searchCache.delete(searchCache.keys().next().value);
  searchCache.set(key, { at: Date.now(), promise });
  return promise;
}

// Jupiter's liquidity is the money a seller can actually get out. On a bonding curve
// that's the curve's real reserve, not the unsold supply it still holds; CoinGecko's
// reserve counts that supply at the token's own price, which can make a token with
// $15 behind it look like it has $3,000.
function toTokens(list) {
  return (Array.isArray(list) ? list : []).filter((t) => ADDR.test(t?.id || "")).map((t) => ({
    address: t.id,
    symbol: String(t.symbol || ""),
    name: String(t.name || ""),
    image: typeof t.icon === "string" && t.icon.startsWith("https://") ? t.icon : null,
    liquidity: Number.isFinite(t.liquidity) ? t.liquidity : null,
    holders: Number.isFinite(t.holderCount) ? t.holderCount : null,
    jupVerified: !!t.isVerified,
    firstPoolAt: t.firstPool?.createdAt ? Date.parse(t.firstPool.createdAt) : null,
  }));
}

// The same records for tokens by address, up to 100 per call. Tokens Jupiter doesn't
// know are simply missing from the result; a failed call gives an empty list.
export async function tokensByMint(addresses) {
  const list = [...new Set(addresses.filter((a) => ADDR.test(a || "")))];
  const out = [];
  for (let i = 0; i < list.length; i += 100) {
    const query = list.slice(i, i + 100).join(",");
    const got = await fetch(`https://api.jup.ag/tokens/v2/search?query=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(8000) })
      .then((r) => (r.ok ? r.json() : []))
      .then(toTokens)
      .catch(() => []);
    out.push(...got);
  }
  return out;
}
