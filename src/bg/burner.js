// The Mintsight wallet: a Solana wallet kept in this browser, for small amounts and
// one-click trades. Its key never leaves this computer and is never sent anywhere.
//
// - The key (a 32-byte Ed25519 seed) is made here with the browser's own crypto and saved
//   only encrypted: AES-GCM with a key derived from the user's password (PBKDF2-SHA256,
//   600,000 rounds). The password itself is never saved. New wallets need a password of
//   12 or more characters (older ones made with 8 still unlock).
// - Unlocking happens in Mintsight's toolbar menu or side panel, never on x.com, where a
//   page script could read keystrokes. While unlocked, the seed sits in session storage,
//   which content scripts and web pages can't read and Chrome clears when it closes. It
//   locks again after 30 minutes. A copied export is wiped from the clipboard after
//   MS_WALLET.clipboardSeconds (clipboard.js).
// - It signs only a swap Jupiter built for it that Mintsight already checked (jupiter.js
//   checkOrder: this wallet signs it and it spends what the user chose). No other
//   transaction can be signed with it.
// - Only Mintsight's own pages can create, unlock, export or remove it (main.js).
import { decodeTx, execute, pendingSwap } from "./jupiter.js";

const STORE = "burner"; // chrome.storage.local: { v, address, salt, iv, ct, createdAt }
const OPEN = "burnerOpen"; // chrome.storage.session: { seed, until }
const UNLOCK_MS = 30 * 60_000;
const ROUNDS = 600_000;
export const BURNER_NAME = "Mintsight wallet";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b) break; out = "1" + out; }
  return out;
}
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const PKCS8_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

// Whether this browser can make Ed25519 keys (Chrome 137 and later).
export async function supported() {
  try { await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign"]); return true; } catch { return false; }
}

async function keysFromSeed(seed) {
  const pkcs8 = new Uint8Array(48);
  pkcs8.set(PKCS8_PREFIX); pkcs8.set(seed, 16);
  const priv = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", priv);
  const pub = Uint8Array.from(atob(jwk.x.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  pkcs8.fill(0);
  return { priv, pub };
}

async function aesKey(password, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const saved = async () => (await chrome.storage.local.get(STORE))[STORE] || null;
const checkPassword = (p) => {
  if (typeof p !== "string" || p.length < 12) throw new Error("Use a password of at least 12 characters.");
  if (p.length > 200) throw new Error("That password is too long.");
};

async function openSeed(password) {
  const rec = await saved();
  if (!rec) throw new Error("There's no Mintsight wallet in this browser.");
  if (typeof password !== "string" || !password) throw new Error("Enter your password.");
  try {
    const key = await aesKey(password, unb64(rec.salt));
    const seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(rec.iv) }, key, unb64(rec.ct)));
    return { rec, seed };
  } catch {
    throw Object.assign(new Error("Wrong password."), { code: "bad_password" });
  }
}

export async function status() {
  const rec = await saved();
  const open = (await chrome.storage.session.get(OPEN))[OPEN];
  const unlocked = !!(rec && open && open.until > Date.now());
  if (open && !unlocked) await chrome.storage.session.remove(OPEN); // expired: don't keep the key around
  return { exists: !!rec, address: rec?.address || null, unlocked, until: unlocked ? open.until : null, supported: rec ? true : await supported() };
}

export async function create({ password }) {
  checkPassword(password);
  if (await saved()) throw new Error("A Mintsight wallet already exists in this browser.");
  if (!(await supported())) throw new Error("This version of Chrome can't make Solana keys. Update Chrome, then try again.");
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const { pub } = await keysFromSeed(seed);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(password, salt), seed));
  const address = base58(pub);
  await chrome.storage.local.set({ [STORE]: { v: 1, address, salt: b64(salt), iv: b64(iv), ct: b64(ct), createdAt: Date.now() } });
  await chrome.storage.session.set({ [OPEN]: { seed: b64(seed), until: Date.now() + UNLOCK_MS } });
  seed.fill(0);
  return { address };
}

export async function unlock({ password }) {
  const { rec, seed } = await openSeed(password);
  await chrome.storage.session.set({ [OPEN]: { seed: b64(seed), until: Date.now() + UNLOCK_MS } });
  seed.fill(0);
  return { address: rec.address };
}

export async function lock() {
  await chrome.storage.session.remove(OPEN);
  return { locked: true };
}

// The private key in the format Phantom, Solflare and Backpack import (base58 of the
// 64-byte secret key). Asks for the password again even when unlocked.
export async function exportKey({ password }) {
  const { seed } = await openSeed(password);
  const { pub } = await keysFromSeed(seed);
  const secret = new Uint8Array(64);
  secret.set(seed); secret.set(pub, 32);
  const out = base58(secret);
  secret.fill(0); seed.fill(0);
  return { secretKey: out };
}

// Deletes the key from this browser. Needs the password, so a stray click can't do it.
export async function remove({ password }) {
  const { seed } = await openSeed(password);
  seed.fill(0);
  await chrome.storage.session.remove(OPEN);
  await chrome.storage.local.remove(STORE);
  return { removed: true };
}

// Signs and sends a swap Mintsight already checked for this wallet (jupiter.js), by its
// request id. Nothing else can be signed here.
export async function swap({ requestId }) {
  if (typeof requestId !== "string" || !requestId) throw new Error("Nothing to sign.");
  const rec = await saved();
  if (!rec) throw new Error("There's no Mintsight wallet in this browser.");
  const open = (await chrome.storage.session.get(OPEN))[OPEN];
  if (!open || !(open.until > Date.now())) {
    await chrome.storage.session.remove(OPEN);
    throw Object.assign(new Error("Your Mintsight wallet is locked. Unlock it in Mintsight's toolbar menu, then try again."), { code: "locked" });
  }
  const pending = await pendingSwap(requestId);
  if (!pending || pending.taker !== rec.address || !pending.tx) throw new Error("This swap has expired. Start it again.");
  const tx = decodeTx(pending.tx);
  const slot = tx.signers.indexOf(rec.address);
  if (slot < 0) throw new Error("This swap isn't for your Mintsight wallet, so it wasn't signed.");

  const seed = unb64(open.seed);
  const { priv, pub } = await keysFromSeed(seed);
  seed.fill(0);
  if (base58(pub) !== rec.address) throw new Error("The unlocked key doesn't match this wallet. Lock it and unlock it again.");
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, priv, tx.message));

  // The same transaction, with this wallet's signature in its place.
  const bytes = unb64(pending.tx);
  const sigsAt = bytes.length - tx.message.length - tx.signatures.length * 64;
  bytes.set(sig, sigsAt + slot * 64);
  await chrome.storage.session.set({ [OPEN]: { ...open, until: Date.now() + UNLOCK_MS } }); // in use: stay unlocked
  const signedTransaction = btoa(String.fromCharCode(...bytes));
  return execute({ signedTransaction, requestId });
}
