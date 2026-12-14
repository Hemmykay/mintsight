// Which launchpad a Meteora Dynamic Bonding Curve (DBC) launch came from. DBC is one shared
// program (dbcij3LW…) that launchpads plug their own curve settings ("config") into, so
// CoinGecko names every one of them just "Meteora". Each curve pool records its config and
// its creator; each config records the wallet that collects its fees. So:
//   - a fee wallet below names the launchpad;
//   - a config whose fee wallet is the coin's own creator means no launchpad: the creator
//     made their own curve settings and launched straight on Meteora (Dec 2026: the copycat
//     BITCOINER, A2jF6D…, did this, skipped its curve and linked to Etchy's real coin).
// Only launchpads checked on real launches are named (Dec 2026 sample of 114 active DBC
// pools): Etchy, 7 of 7 coins with its …ETCH addresses on fee wallet CwvyvNt9….
// Bags, Jupiter Studio, Believe and Moonshot also run on DBC but aren't named until their
// fee wallets are checked the same way.
import { rpc } from "./solana.js";

export const DBC_LAUNCHPADS = {
  CwvyvNt9DrvcVjtaPCmkdhsquoNshxFRta7HyzJxSVEw: "Etchy",
};

// Byte offsets in DBC accounts: VirtualPool config @72, creator @104;
// PoolConfig fee_claimer @40.
const POOL_CONFIG = 72, POOL_CREATOR = 104, CONFIG_FEE_CLAIMER = 40;

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}
const bytesOf = (acc) => {
  const d = acc?.data?.[0];
  if (typeof d !== "string") return null;
  try { return Uint8Array.from(atob(d), (c) => c.charCodeAt(0)); } catch { return null; }
};
const key = (bytes, at) => (bytes && bytes.length >= at + 32 ? b58(bytes.subarray(at, at + 32)) : null);

export const poolInfo = (acc) => { const b = bytesOf(acc); return { config: key(b, POOL_CONFIG), creator: key(b, POOL_CREATOR) }; };
export const feeClaimerOf = (acc) => key(bytesOf(acc), CONFIG_FEE_CLAIMER);

// fee wallet + creator -> { launchpad, direct } or null (unknown: keep "Meteora").
export function label(feeClaimer, creator) {
  if (!feeClaimer) return null;
  if (DBC_LAUNCHPADS[feeClaimer]) return { launchpad: DBC_LAUNCHPADS[feeClaimer], direct: false };
  if (creator && feeClaimer === creator) return { launchpad: "Meteora (no launchpad)", direct: true };
  return null;
}

const claimers = new Map(); // config -> fee wallet (a config doesn't change)

// Mintsight's proxy takes at most 5 accounts per getMultipleAccounts.
async function accounts(addrs, rpcFn) {
  const out = [];
  for (let i = 0; i < addrs.length; i += 5) {
    const v = (await rpcFn("getMultipleAccounts", [addrs.slice(i, i + 5), { encoding: "base64" }]))?.value || [];
    for (let j = 0; j < Math.min(5, addrs.length - i); j++) out.push(v[j] ?? null);
  }
  return out;
}

// pool addresses (up to 15) -> Map(pool -> { launchpad, direct }). Never throws.
export async function dbcLaunchpads(pools, rpcFn = rpc) {
  const out = new Map();
  if (!pools.length) return out;
  try {
    pools = pools.slice(0, 15);
    const accs = await accounts(pools, rpcFn);
    const info = pools.map((p, i) => [p, poolInfo(accs[i])]);
    const need = [...new Set(info.map(([, x]) => x.config).filter((c) => c && !claimers.has(c)))];
    if (need.length) {
      const cfgs = await accounts(need, rpcFn);
      need.forEach((c, i) => { const f = feeClaimerOf(cfgs[i]); if (f) claimers.set(c, f); });
      if (claimers.size > 500) claimers.delete(claimers.keys().next().value);
    }
    for (const [p, x] of info) {
      const l = label(claimers.get(x.config), x.creator);
      if (l) out.set(p, l);
    }
  } catch { /* the label stays "Meteora" */ }
  return out;
}
