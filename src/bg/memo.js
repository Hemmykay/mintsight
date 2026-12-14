// Short-lived answers shared by every tab, card and the side panel: the same question
// within these times gets the same answer, and a question already being answered waits
// for that answer instead of asking again. Only reads: nothing that signs or sends.
export const MEMO_MS = {
  report: 30_000, // a token's lineup and safety facts
  mintCheck: 60_000,
  bundle: 30_000, // short: a brand-new launch may not be readable yet
  launches: 10_000,
  logo: 10 * 60_000,
  chart: 30_000,
  balances: 4_000, // short: it changes when a swap lands
  positions: 4_000,
  buyOrder: 5_000, // price-only quotes; a quote for a wallet (taker) is never shared
};
const memo = new Map(); // key -> { at, ttl, promise }
const memoKey = (m) => (m.type === "buyOrder" && m.taker ? null : JSON.stringify(m));
export function memoized(msg, run) {
  const ttl = MEMO_MS[msg.type];
  const key = ttl && memoKey(msg);
  if (!key) return run();
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.promise;
  const promise = Promise.resolve().then(run);
  memo.set(key, { at: Date.now(), ttl, promise });
  promise.catch(() => { if (memo.get(key)?.promise === promise) memo.delete(key); }); // a failure isn't kept
  if (memo.size > 400) memo.delete(memo.keys().next().value);
  return promise;
}
// After a swap, the wallet's balances are read fresh.
export const forgetBalances = () => { for (const k of memo.keys()) if (/"type":"(balances|positions)"/.test(k)) memo.delete(k); };
