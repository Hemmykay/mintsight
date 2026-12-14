// A token's own name, symbol and logo, read from its onchain metadata: the Metaplex metadata account,
// or the metadata extension of a Token-2022 mint. That is the logo the team set and
// that wallets show; CoinGecko's copy can be out of date (xSOL's was).
import { rpc } from "./solana.js";

const METAPLEX = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
const TTL = 6 * 3_600_000;

// ---- base58 and program addresses ----------------------------------------------

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58decode(s) {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error("Not base58");
    n = n * 58n + BigInt(i);
  }
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch !== "1") break; out.unshift(0); }
  return Uint8Array.from(out);
}
function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}

// Is this 32-byte string a point on ed25519? Program addresses must not be.
const P = 2n ** 255n - 19n;
const mod = (a) => ((a % P) + P) % P;
function pow(b, e) {
  let r = 1n;
  b = mod(b);
  for (; e > 0n; e >>= 1n, b = (b * b) % P) if (e & 1n) r = (r * b) % P;
  return r;
}
const D = mod(-121665n * pow(121666n, P - 2n));
function onCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  y &= (1n << 255n) - 1n;
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const x2 = mod((y2 - 1n) * pow(D * y2 + 1n, P - 2n));
  return x2 === 0n || pow(x2, (P - 1n) / 2n) === 1n;
}

async function findProgramAddress(seeds, programId) {
  const program = b58decode(programId);
  const marker = new TextEncoder().encode("ProgramDerivedAddress");
  for (let bump = 255; bump >= 0; bump--) {
    const parts = [...seeds, Uint8Array.of(bump), program, marker];
    const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { buf.set(p, o); o += p.length; }
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
    if (!onCurve(hash)) return b58encode(hash);
  }
  throw new Error("No program address");
}

// ---- reading the metadata ------------------------------------------------------

function borshString(view, bytes, at) {
  const len = view.getUint32(at, true);
  const s = new TextDecoder().decode(bytes.subarray(at + 4, at + 4 + len)).replace(/\0+$/, "").trim();
  return { s, next: at + 4 + len };
}

// A mint's name, symbol and metadata URI as set onchain: the Metaplex metadata
// account, or else the metadata extension of a Token-2022 mint. This is what wallets
// show, and it beats CoinGecko's copy, which can lag a rename (Hylo's sHYUSD became
// eHYUSD onchain while CoinGecko still listed the old ticker).
function readMetaplex(acct) {
  if (!acct || !Array.isArray(acct.data) || acct.data[1] !== "base64") return null;
  const bytes = Uint8Array.from(atob(acct.data[0]), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  let at = 1 + 32 + 32; // key, update authority, mint
  const name = borshString(view, bytes, at); at = name.next;
  const symbol = borshString(view, bytes, at); at = symbol.next;
  const uri = borshString(view, bytes, at);
  return { name: name.s, symbol: symbol.s, uri: uri.s || null };
}
function readToken2022(mintAcct) {
  const st = (mintAcct?.data?.parsed?.info?.extensions || []).find((e) => e.extension === "tokenMetadata")?.state;
  return st ? { name: String(st.name || "").trim(), symbol: String(st.symbol || "").trim(), uri: st.uri || null } : null;
}

const metaCache = new Map(); // mint -> { at, promise }
async function readMeta(mints) {
  // Two mints a call: each needs its metadata account and the mint itself, and the
  // proxy allows five accounts a call.
  const out = new Map();
  for (let i = 0; i < mints.length; i += 2) {
    const part = mints.slice(i, i + 2);
    const pdas = await Promise.all(part.map((m) => findProgramAddress([new TextEncoder().encode("metadata"), b58decode(METAPLEX), b58decode(m)], METAPLEX)));
    const res = await rpc("getMultipleAccounts", [[...pdas, ...part], { encoding: "jsonParsed", commitment: "confirmed" }]);
    const v = res?.value || [];
    part.forEach((m, j) => {
      const mintAcct = v[part.length + j];
      if (!mintAcct) return out.set(m, { exists: false });
      const meta = readMetaplex(v[j]) || readToken2022(mintAcct);
      out.set(m, meta ? { exists: true, ...meta } : { exists: true, name: null, symbol: null, uri: null });
    });
  }
  return out;
}

// { mint: { exists, name, symbol, uri } } for each mint read; mints that couldn't be
// read (RPC down) are left out, so callers fall back to CoinGecko's data.
export async function onchainMeta(mints) {
  const want = [...new Set(mints)].filter((m) => typeof m === "string" && m);
  const now = Date.now();
  const todo = want.filter((m) => !(metaCache.get(m)?.at > now - TTL));
  for (let i = 0; i < todo.length; i += 2) {
    const part = todo.slice(i, i + 2);
    const p = readMeta(part);
    for (const m of part) metaCache.set(m, { at: now, promise: p.then((r) => r.get(m) || null) });
    p.catch(() => part.forEach((m) => metaCache.delete(m)));
  }
  if (metaCache.size > 1000) for (const k of [...metaCache.keys()].slice(0, 200)) metaCache.delete(k);
  const out = {};
  await Promise.all(want.map(async (m) => {
    try { const r = await metaCache.get(m)?.promise; if (r) out[m] = r; } catch {}
  }));
  return out;
}

async function metadataUri(mint) {
  return (await onchainMeta([mint]))[mint]?.uri || null;
}

// Where a link can be fetched from. IPFS content goes through gateways that still
// answer (ipfs.io, dweb.link and nftstorage.link refuse or are gone); Arweave links
// through arweave.net.
const IPFS_GATEWAYS = ["https://ipfs.filebase.io/ipfs/", "https://gateway.pinata.cloud/ipfs/"];
function fetchableUrls(raw) {
  if (!raw) return [];
  const s = String(raw).trim();
  let ipfs = null;
  if (s.startsWith("ipfs://")) ipfs = s.slice(7).replace(/^ipfs\//, "");
  else {
    const m = s.match(/^https:\/\/([a-z0-9]{46,})\.ipfs\.[^/]+(\/.*)?$/i) || s.match(/^https:\/\/[^/]+\/ipfs\/(.+)$/i);
    if (m) ipfs = m[1] + (m[2] && m[2] !== "/" ? m[2] : "");
  }
  if (ipfs) return IPFS_GATEWAYS.map((g) => g + ipfs);
  if (s.startsWith("ar://")) return [`https://arweave.net/${s.slice(5)}`];
  return /^https:\/\//i.test(s) ? [s] : [];
}

// Mintsight may only fetch from sites it has permission for: a list of common
// metadata hosts in the manifest, or any site if the user allowed that in settings.
export async function mayFetch(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (await chrome.permissions.contains({ origins: [`${u.origin}/*`] }));
  } catch {
    return false;
  }
}

const LOOKS_LIKE_IMAGE = /\.(png|jpe?g|gif|webp|svg)(\?|$)/i;

// The logo's possible URLs (one, or one per IPFS gateway), or [] when unknown.
async function readLogoUrls(mint) {
  const raw = await metadataUri(mint);
  const urls = fetchableUrls(raw);
  if (!urls.length) return [];
  if (LOOKS_LIKE_IMAGE.test(raw)) return urls; // some tokens point straight at an image
  for (const uri of urls) {
    if (!(await mayFetch(uri))) continue;
    try {
      const res = await fetch(uri, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const text = await res.text();
      if (text.length > 200_000) return [];
      const json = JSON.parse(text);
      return fetchableUrls(json?.image || json?.properties?.files?.find?.((f) => /^image\//.test(f?.type || ""))?.uri);
    } catch {}
  }
  return [];
}

const cache = new Map(); // mint -> { at, promise }
export function metadataLogoUrls(mint) {
  const hit = cache.get(mint);
  if (hit && Date.now() - hit.at < TTL) return hit.promise;
  const promise = readLogoUrls(mint).catch(() => []);
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  cache.set(mint, { at: Date.now(), promise });
  return promise;
}
