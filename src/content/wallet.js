// Runs in X's own page and on Mintsight's signing page, mintsight.fun/sign (MAIN world), because Solana wallets (Phantom, Solflare,
// Backpack…) announce themselves there through Wallet Standard. It lets Mintsight's
// content script list the wallets, connect one and ask it to sign a swap.
//
// It never holds keys and never sends anything on its own: every signature is approved
// by the user in the wallet's own window, which shows what the transaction does.
// Messages to and from the content script go over a private, sealed line (channel.js), so no
// other script on X can see a swap being signed, answer in the wallet's place, or slip
// its own transaction in at the moment the user expects a wallet window.
(() => {
  if (window.__mintsightWallet) return;
  window.__mintsightWallet = true;

  const CHAIN = "solana:mainnet";
  const wallets = new Set();
  const usable = (w) =>
    w?.features?.["standard:connect"] &&
    (w.features["solana:signTransaction"] || w.features["solana:signAndSendTransaction"]) &&
    (w.chains || []).includes(CHAIN);

  // Wallet Standard handshake: wallets that load before or after us both get found.
  const api = { register: (...ws) => { ws.forEach((w) => usable(w) && wallets.add(w)); return () => ws.forEach((w) => wallets.delete(w)); } };
  window.addEventListener("wallet-standard:register-wallet", (e) => { try { e.detail(api); } catch {} });
  try { window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api })); } catch {}

  // Any script can announce a wallet. Two with the same name means one is pretending.
  const find = (name) => {
    const same = [...wallets].filter((w) => w.name === name);
    if (same.length > 1) throw new Error(`Two wallets on this page call themselves ${name}. One may be fake, so Mintsight won't use either. Check your browser extensions.`);
    return same[0];
  };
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
  const accountOf = (w, address) => (w.accounts || []).find((a) => a.address === address);

  const ops = {
    list: () => [...wallets].map((w) => ({ name: String(w.name).slice(0, 40), icon: /^data:image\//.test(w.icon || "") ? w.icon : null })),

    async connect({ name }) {
      const w = find(name);
      if (!w) throw new Error(`${name} isn't available on this page.`);
      const { accounts } = await w.features["standard:connect"].connect();
      const acc = (accounts || w.accounts || []).find((a) => (a.chains || [CHAIN]).includes(CHAIN));
      if (!acc) throw new Error(`${name} has no Solana account connected.`);
      return { name: w.name, address: acc.address };
    },

    // The wallet the user connected before, if it still trusts this site: Wallet Standard's
    // silent connect, which never opens the wallet's window. Only the public address comes
    // back; signing still needs the user's approval each time. null when it doesn't.
    async restore({ name }) {
      const w = find(name);
      if (!w) return { missing: true };
      const pick = (list) => (list || []).find((a) => (a.chains || [CHAIN]).includes(CHAIN));
      let acc = pick(w.accounts);
      if (!acc) acc = pick((await w.features["standard:connect"].connect({ silent: true }))?.accounts);
      return acc ? { name: w.name, address: acc.address } : null;
    },

    // Returns { signed } (base64, for Jupiter to submit) or, for wallets that can only
    // sign and send in one step, { signature }.
    async sign({ name, address, transaction }) {
      const w = find(name);
      const account = w && accountOf(w, address);
      if (!account) throw new Error("The wallet is no longer connected. Connect it again.");
      const bytes = b64.from(transaction);
      if (w.features["solana:signTransaction"]) {
        const [out] = await w.features["solana:signTransaction"].signTransaction({ account, transaction: bytes, chain: CHAIN });
        return { signed: b64.to(out.signedTransaction) };
      }
      const [out] = await w.features["solana:signAndSendTransaction"].signAndSendTransaction({ account, transaction: bytes, chain: CHAIN });
      return { signature: base58(out.signature) };
    },
  };

  // Mintsight's private line to its content script (see channel.js). Keeps the first
  // key handed over at document start, then only trusts messages sealed with it. The
  // functions it relies on are kept now, so page code that loads later can't swap them.
  function line(name, onMessage) {
    const apply = Reflect.apply, subtle = crypto.subtle, S = SubtleCrypto.prototype;
    const [importKey, encrypt, decrypt] = [S.importKey, S.encrypt, S.decrypt];
    const random = Crypto.prototype.getRandomValues.bind(crypto);
    const [parse, stringify] = [JSON.parse, JSON.stringify];
    const [encode, decode] = [TextEncoder.prototype.encode, TextDecoder.prototype.decode];
    const enc = new TextEncoder(), dec = new TextDecoder();
    const [toB64, fromB64, fromCode] = [btoa, atob, String.fromCharCode];
    const post = window.postMessage.bind(window), origin = location.origin;
    const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += apply(fromCode, null, bytes.subarray(i, i + 0x8000)); return toB64(s); };
    const unb64 = (s) => { const t = fromB64(s), out = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) out[i] = t.charCodeAt(i); return out; };
    const aad = (to) => apply(encode, enc, [`${name}|${to}`]);
    let key = null;
    const seen = new Set();

    const onKey = (e) => {
      if (key) return;
      let d;
      try { d = parse(e.detail); } catch { return; }
      if (d?.name !== name || typeof d.key !== "string") return;
      key = apply(importKey, subtle, ["raw", unb64(d.key), "AES-GCM", false, ["encrypt", "decrypt"]]);
      document.removeEventListener("mintsight:key", onKey);
      document.dispatchEvent(new CustomEvent("mintsight:ack", { detail: name }));
    };
    document.addEventListener("mintsight:key", onKey);
    document.dispatchEvent(new CustomEvent("mintsight:hello", { detail: name }));

    const send = async (msg) => {
      if (!key) return;
      const iv = random(new Uint8Array(12));
      const ct = await apply(encrypt, subtle, [{ name: "AES-GCM", iv, additionalData: aad("cs") }, await key, apply(encode, enc, [stringify(msg)])]);
      post({ source: "mintsight-sealed", ch: name, to: "cs", iv: b64(iv), ct: b64(new Uint8Array(ct)) }, origin);
    };
    window.addEventListener("message", async (e) => {
      const d = e.data;
      if (!key || e.source !== window || d?.source !== "mintsight-sealed" || d.ch !== name || d.to !== "page") return;
      if (typeof d.iv !== "string" || typeof d.ct !== "string" || d.ct.length > 2_000_000 || seen.has(d.iv)) return;
      let msg;
      try { msg = parse(apply(decode, dec, [await apply(decrypt, subtle, [{ name: "AES-GCM", iv: unb64(d.iv), additionalData: aad("page") }, await key, unb64(d.ct)])])); }
      catch { return; } // not sealed with Mintsight's key
      seen.add(d.iv);
      if (seen.size > 5000) seen.delete(seen.values().next().value);
      onMessage(msg, send);
    });
    return send;
  }

  line("wallet", async (m, reply) => {
    if (!m || typeof m.op !== "string" || !Object.hasOwn(ops, m.op)) return;
    let out;
    try { out = { ok: true, data: await ops[m.op](m) }; }
    catch (err) {
      const text = String(err?.message || err || "");
      out = { ok: false, rejected: /reject|declin|cancel|denied/i.test(text) || err?.code === 4001, error: text.slice(0, 200) || "The wallet returned an error." };
    }
    reply({ id: m.id, ...out });
  });
})();
