// The real money in a launchpad's bonding curve, read from the curve account itself.
//
// While a token is still on its curve, the curve holds the unsold supply. CoinGecko
// values that supply at the token's own price and counts it as liquidity (Jupiter does
// the same for some curves), so a token with $1 behind it can show $3,000. What a
// seller can actually get out is the curve's real quote reserve: the SOL, USDC or other
// token buyers have paid in. Collected fees sit in the same vault but aren't counted.

import { rpc } from "./solana.js";

const SOL = "So11111111111111111111111111111111111111112";

// Where each program keeps its real quote reserve, and whether the curve is still live.
const PROGRAMS = {
  // pump.fun BondingCurve: virtual token, virtual quote, real token, real quote (u64s from
  // byte 8), then `complete` at 48.
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": (b) => ({ raw: u64(b, 32), open: b[48] === 0 }),
  // Raydium LaunchLab PoolState (also LetsBonk, stonk.fun and others): status at 17
  // (0 while trading on the curve), quote decimals at 19, real quote at 61.
  "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj": (b) => ({ raw: u64(b, 61), open: b[17] === 0, decimals: b[19] }),
  // Meteora Dynamic Bonding Curve VirtualPool (Bags, Believe and others): quote reserve
  // at 240, is_migrated at 305.
  "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN": (b) => ({ raw: u64(b, 240), open: b[305] === 0 }),
};

const u64 = (b, o) => Number(new DataView(b.buffer, b.byteOffset + o, 8).getBigUint64(0, true));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// Accounts in fives (the most Mintsight's proxy reads at once), all at the same time.
async function accounts(addresses, encoding) {
  const chunks = [];
  for (let i = 0; i < addresses.length; i += 5) chunks.push(addresses.slice(i, i + 5));
  const got = await Promise.all(chunks.map((c) => rpc("getMultipleAccounts", [c, { encoding, commitment: "confirmed" }]).then((r) => r?.value || [], () => c.map(() => undefined))));
  return got.flat();
}

const decimalsCache = new Map([[SOL, 9]]);
async function decimalsOf(mints) {
  const missing = [...new Set(mints)].filter((m) => !decimalsCache.has(m));
  if (missing.length) {
    const got = await accounts(missing, "jsonParsed");
    missing.forEach((m, i) => {
      const d = got[i]?.data?.parsed?.info?.decimals;
      if (Number.isInteger(d)) decimalsCache.set(m, d);
    });
  }
}

// For each pool address: { usd, open } from its curve account, or { unreadable: true }
// when the account couldn't be read or belongs to a program not listed above. `quotePrice`
// is the USD price of the pool's quote token (CoinGecko's, from the same pool).
export async function curveLiquidity(pools) {
  const out = new Map();
  if (!pools.length) return out;
  const infos = await accounts(pools.map((p) => p.address), "base64");
  const read = pools.map((p, i) => {
    const info = infos[i];
    const parse = info && PROGRAMS[info.owner];
    if (!parse) return null;
    try { return { ...parse(fromB64(info.data[0])), quoteMint: p.quoteMint }; } catch { return null; }
  });
  await decimalsOf(read.filter((r) => r && r.decimals == null).map((r) => r.quoteMint).filter(Boolean));
  pools.forEach((p, i) => {
    const r = read[i];
    const decimals = r?.decimals ?? decimalsCache.get(r?.quoteMint);
    if (!r || decimals == null || !(p.quotePrice > 0)) return out.set(p.address, { unreadable: true });
    out.set(p.address, { open: r.open, usd: r.open ? (r.raw / 10 ** decimals) * p.quotePrice : 0 });
  });
  return out;
}
