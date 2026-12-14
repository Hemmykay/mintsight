// Bundled launches: several wallets buying in the same block as a token's launch, which
// on Solana usually means one person split a big early buy across wallets (a Jito bundle).
// Found from CoinGecko's trades in the first seconds after the token's first pool opened.
// CoinGecko keeps 30 days of trades, so older tokens have no answer here.
import { cg, tokensMulti, planInfo } from "./coingecko.js";

const WINDOW_S = 20; // seconds after the pool opened
const MAX_PAGES = 3;
const DAY = 86_400_000;
const done = new Map(); // mint -> answer (a launch doesn't change)

export async function launchBundle({ mint, launchedAt }) {
  if (!mint || !Number.isFinite(launchedAt)) return { status: "unknown" };
  if (Date.now() - launchedAt > 29 * DAY) return { status: "too_old" };
  if (!(await planInfo()).paid) return { status: "unavailable" }; // needs CoinGecko's Analyst plan or above
  if (done.has(mint)) return done.get(mint);

  const start = Math.floor(launchedAt / 1000);
  const end = Math.min(start + WINDOW_S, Math.floor(Date.now() / 1000));
  const trades = [];
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await cg(`/networks/solana/tokens/${encodeURIComponent(mint)}/trades/range`,
      { from: start - 5, to: end, per_page: 300, cursor }, 5 * 60_000);
    trades.push(...(res?.data || []).map((t) => t.attributes || {}));
    cursor = res?.meta?.next_cursor;
    if (!cursor) break;
  }
  if (!trades.length) return { status: "no_trades" };

  // The launch block: the earliest block with a trade in this token.
  const first = Math.min(...trades.map((t) => Number(t.block_number)).filter(Number.isFinite));
  const wallets = new Map();
  for (const t of trades) {
    if (Number(t.block_number) !== first || t.kind !== "buy" || t.to_token_address !== mint) continue;
    const amount = Number(t.to_token_amount);
    if (t.tx_from_address && amount > 0) wallets.set(t.tx_from_address, (wallets.get(t.tx_from_address) || 0) + amount);
  }
  const info = await tokensMulti([mint]).catch(() => null);
  const supply = Number(info?.data?.[0]?.attributes?.normalized_total_supply);
  const bought = [...wallets.values()].reduce((s, a) => s + a, 0);
  const answer = {
    status: "ok",
    block: first,
    wallets: [...wallets].map(([address, amount]) => ({ address, amount })),
    // The launch block's transactions, for spotting the launch tool (launchtools.js).
    sigs: [...new Set(trades.filter((t) => Number(t.block_number) === first && t.tx_hash).map((t) => t.tx_hash))].slice(0, 3),
    pct: supply > 0 ? (bought / supply) * 100 : null,
  };
  // Only a launch more than WINDOW_S seconds old is complete.
  if (Date.now() / 1000 > start + WINDOW_S + 60) {
    done.set(mint, answer);
    if (done.size > 300) done.delete(done.keys().next().value);
  }
  return answer;
}
