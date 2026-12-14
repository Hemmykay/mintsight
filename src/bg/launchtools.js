// Which launch tool made a token, named only on a mark that tool's own launches carry
// (the way DEFADE describes it: its metadata server, its program, its fee wallet), never
// on a guess. Each entry below was checked on real pump.fun launches (Dec 2026 sample of
// 180 launches) before it went in:
//   J7      27 of 180 launches had metadata on j7m.io; its J7pour… program showed up in
//           launches on j7m.io only.
//   uxento  metadata on meta.uxento.io; each of those launches paid uxento's uxto… fee
//           wallet inside the launch block.
//   RapidLaunch  3 of 180 had metadata on m.rapidlaunch.io; all 3 called its rapidV5…
//           program, which no other launch in the sample did. One had a single buyer in
//           the launch block, so it isn't treated as a bundler by itself.
// Proxima and Sumo publish no address and didn't show up in the sample, so they aren't
// named yet. `bundler: true` would mark a tool that exists to bundle (a
// critical flag on its own); deployers like J7 and uxento are named, and only count
// against a token when the launch block was bundled too.
import { onchainMeta } from "./metadata.js";
import { rpc } from "./solana.js";

export const LAUNCH_TOOLS = [
  { id: "j7", name: "J7", bundler: false, hosts: ["j7m.io"], programs: ["J7pourVwqP1VtRNBiFNqbdGxwkx7ta2LHAURURRRJqmd"], feeWallets: [] },
  { id: "rapidlaunch", name: "RapidLaunch", bundler: false, hosts: ["rapidlaunch.io"], programs: ["rapidV5DAKtecYzetwCNoxXWHpezjeg4hGt9BGiVcGW"], feeWallets: [] },
  { id: "uxento", name: "uxento", bundler: false, hosts: ["meta.uxento.io"], programs: [], feeWallets: ["uxtoRPdPjRekYmxs1uUqVRZWh38iqonc9KgPuZXPeSY"] },
];

const pub = ({ id, name, bundler }, via) => ({ id, name, bundler, via });
const hostOf = (uri) => { try { return new URL(uri).hostname.toLowerCase(); } catch { return ""; } };

// The tool whose metadata server holds this URI, or null.
export function toolByHost(uri) {
  const host = hostOf(uri);
  if (!host) return null;
  const t = LAUNCH_TOOLS.find((x) => x.hosts.some((hh) => host === hh || host.endsWith(`.${hh}`)));
  return t ? pub(t, "metadata") : null;
}

// The tool whose program or fee wallet appears in these (parsed) transactions, or null.
export function toolByTransactions(txs) {
  for (const tx of txs) {
    if (!tx?.transaction?.message) continue;
    const msg = tx.transaction.message;
    const ixs = [...(msg.instructions || []), ...(tx.meta?.innerInstructions || []).flatMap((g) => g.instructions || [])];
    const programs = new Set(ixs.map((i) => i.programId));
    const paid = new Set(ixs.filter((i) => i.program === "system" && i.parsed?.type === "transfer").map((i) => i.parsed.info?.destination));
    for (const t of LAUNCH_TOOLS) {
      if (t.programs.some((p) => programs.has(p))) return pub(t, "program");
      if (t.feeWallets.some((w) => paid.has(w))) return pub(t, "fee");
    }
  }
  return null;
}

const done = new Map(); // mint -> answer (a launch doesn't change)

// { mint, sigs: launch-block transaction ids (bundles.js) } -> the tool or null.
export async function launchTool({ mint, sigs = [] }) {
  if (!mint) return null;
  if (done.has(mint)) return done.get(mint);
  const meta = await onchainMeta([mint]).catch(() => ({}));
  let tool = toolByHost(meta[mint]?.uri);
  if (!tool && sigs.length) {
    // Solana's newer (version 1) transactions need maxSupportedTransactionVersion 1.
    const txs = await Promise.all(sigs.slice(0, 3).map((s) =>
      rpc("getTransaction", [s, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }]).catch(() => null)));
    tool = toolByTransactions(txs);
  }
  if (meta[mint]) {
    done.set(mint, tool);
    if (done.size > 300) done.delete(done.keys().next().value);
  }
  return tool;
}
