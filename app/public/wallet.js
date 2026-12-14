// Browser wallets on the web app: Phantom, Backpack, Solflare… announce themselves to the
// page through Wallet Standard, the same way the extension finds them on X
// (src/content/wallet.js), so here the page talks to them directly. No key is ever held:
// every connection and every swap is approved in the wallet's own window.
const CHAIN = "solana:mainnet";
const wallets = new Set();
const usable = (w) =>
  w?.features?.["standard:connect"] &&
  (w.features["solana:signTransaction"] || w.features["solana:signAndSendTransaction"]) &&
  (w.chains || []).includes(CHAIN);
const changed = new Set();
const api = {
  register: (...ws) => {
    ws.forEach((w) => usable(w) && wallets.add(w));
    changed.forEach((f) => f());
    return () => { ws.forEach((w) => wallets.delete(w)); changed.forEach((f) => f()); };
  },
};
window.addEventListener("wallet-standard:register-wallet", (e) => { try { e.detail(api); } catch {} });
try { window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api })); } catch {}

export const onWallets = (f) => changed.add(f);

// Two wallets with one name means one is pretending: neither is used.
function find(name) {
  const same = [...wallets].filter((w) => w.name === name);
  if (same.length > 1) throw new Error(`Two wallets call themselves ${name}. One may be fake, so Mintsight won't use either. Check your browser extensions.`);
  return same[0];
}
const pickAccount = (list) => (list || []).find((a) => (a.chains || [CHAIN]).includes(CHAIN));

export const list = () => [...wallets].map((w) => ({ name: String(w.name).slice(0, 40), icon: /^data:image\//.test(w.icon || "") ? w.icon : null }));

export async function connect(name, { silent = false } = {}) {
  const w = find(name);
  if (!w) throw new Error(`${name} isn't available in this browser.`);
  let acc = silent ? pickAccount(w.accounts) : null;
  if (!acc) acc = pickAccount((await w.features["standard:connect"].connect(silent ? { silent: true } : undefined))?.accounts || w.accounts);
  if (!acc) { if (silent) return null; throw new Error(`${name} has no Solana account connected.`); }
  return { name: w.name, address: acc.address };
}

export async function disconnect(name) {
  const w = find(name);
  await w?.features?.["standard:disconnect"]?.disconnect().catch(() => {});
}

const b64 = {
  from: (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0)),
  to: (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); },
};
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b) break; out = "1" + out; }
  return out;
}

// { signed } (base64, for Jupiter to submit) or, for wallets that only sign and send in
// one step, { signature }. A refusal in the wallet throws with .rejected = true.
export async function sign(name, address, transaction) {
  const w = find(name);
  const account = w && (w.accounts || []).find((a) => a.address === address);
  if (!account) throw new Error("The wallet is no longer connected. Connect it again.");
  const bytes = b64.from(transaction);
  try {
    if (w.features["solana:signTransaction"]) {
      const [out] = await w.features["solana:signTransaction"].signTransaction({ account, transaction: bytes, chain: CHAIN });
      return { signed: b64.to(out.signedTransaction) };
    }
    const [out] = await w.features["solana:signAndSendTransaction"].signAndSendTransaction({ account, transaction: bytes, chain: CHAIN });
    return { signature: base58(out.signature) };
  } catch (err) {
    const text = String(err?.message || err || "");
    throw Object.assign(new Error(text.slice(0, 200) || "The wallet returned an error."), { rejected: /reject|declin|cancel|denied/i.test(text) || err?.code === 4001 });
  }
}
