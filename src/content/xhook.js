// Runs in X's own page (MAIN world) from document start. It only listens: when X
// itself fetches the asset behind a cashtag (its smartTagHoverCardQuery), the answer
// is passed to Mintsight's content script over a private, sealed line (channel.js), so other
// scripts on X can't feed it a fake answer. Mintsight never sends X requests of its
// own, and never changes X's requests or responses.
(() => {
  if (window.__mintsightHook) return;
  window.__mintsightHook = true;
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
  const send = line("x", () => {});

  const QUERY = /\/graphql\/[^/]+\/smartTagHoverCardQuery\?/;
  const SOLANA = /\/crypto\/solana\//;
  const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  function report(url, text) {
    let symbol = null;
    try { symbol = JSON.parse(new URL(url, location.href).searchParams.get("variables") || "{}").assetSymbol || null; } catch {}
    let asset = null;
    try { asset = JSON.parse(text)?.data?.finance_asset_data?.asset || null; } catch {}
    if (!symbol || !asset) return;
    const address = asset.crypto?.contract_address || "";
    const onSolana = !!asset.crypto && MINT.test(address) && (SOLANA.test(asset.crypto.chain_logo_url || "") || SOLANA.test(asset.logo_url || ""));
    send({
      type: "cashtag",
      symbol,
      asset: {
        kind: asset.crypto ? "crypto" : "other",
        solana: onSolana,
        mint: onSolana ? address : null,
        name: String(asset.name || ""),
        ticker: String(asset.ticker || symbol),
        logo: typeof asset.logo_url === "string" && asset.logo_url.startsWith("https://abs.twimg.com/") ? asset.logo_url : null,
      },
    });
  }

  const urlOf = (input) => (typeof input === "string" ? input : input?.url || String(input));

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const p = origFetch.apply(this, arguments);
    const url = urlOf(input);
    if (QUERY.test(url)) p.then((res) => res.clone().text()).then((t) => report(url, t), () => {});
    return p;
  };

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (QUERY.test(String(url))) {
      this.addEventListener("load", () => {
        try { report(String(url), this.responseText); } catch {}
      });
    }
    return open.apply(this, arguments);
  };
})();
