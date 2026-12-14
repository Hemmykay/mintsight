// A private line between Mintsight's content script and its two page-world helpers
// (xhook.js and wallet.js), so nothing else on X can read, forge or replay what they
// say: not X's own code, not another extension's page script, not injected code.
//
// 1. Key. At document start, before X has a single script on the page, this script
//    makes a random AES-GCM key per helper and hands it over with a synchronous DOM
//    event. The helpers are listed first in manifest.json, so they're listening when
//    it's offered. Each keeps the first key it gets and confirms with "ack". Once a
//    key is confirmed it is never sent again. A helper that loads after the first
//    offer asks with "hello", which is answered only while the page still has no
//    scripts of its own (the helpers are injected by Chrome, not as <script> tags).
// 2. Messages go through window.postMessage, sealed with that key. The channel name
//    and direction are bound into each seal, and each seal is accepted once.
(() => {
  if (globalThis.MS_CHANNEL) return;
  const NAMES = ["x", "wallet"];
  // No script of the page's own yet. Test pages mark theirs with data-ms. Another
  // extension's tag (wallets like Phantom add one at document start) doesn't count: that
  // extension's page code can listen for the key with or without a tag.
  const ours = () => [...document.scripts].every((s) => s.dataset.ms != null || /^(chrome|moz)-extension:\/\//.test(s.src));
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  const lines = {};
  for (const name of NAMES) {
    let raw = crypto.getRandomValues(new Uint8Array(32));
    const key = crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    let open = false;
    const listeners = new Set();
    const seen = new Set();
    lines[name] = {
      get open() { return open; },
      async post(msg) {
        if (!open) return;
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(`${name}|page`) }, await key, enc.encode(JSON.stringify(msg)));
        window.postMessage({ source: "mintsight-sealed", ch: name, to: "page", iv: b64(iv), ct: b64(new Uint8Array(ct)) }, location.origin);
      },
      listen(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      _offer() {
        if (open || !raw) return;
        document.dispatchEvent(new CustomEvent("mintsight:key", { detail: JSON.stringify({ name, key: b64(raw) }) }));
      },
      _ack() { open = true; raw = null; }, // the key is never handed out again
      async _receive(d) {
        if (!open || typeof d.iv !== "string" || typeof d.ct !== "string" || d.ct.length > 2_000_000 || seen.has(d.iv)) return;
        let msg;
        try {
          const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(d.iv), additionalData: enc.encode(`${name}|cs`) }, await key, unb64(d.ct));
          msg = JSON.parse(dec.decode(pt));
        } catch { return; } // not sealed with this line's key
        seen.add(d.iv);
        if (seen.size > 5000) seen.delete(seen.values().next().value);
        for (const fn of [...listeners]) { try { fn(msg); } catch {} }
      },
    };
  }

  document.addEventListener("mintsight:ack", (e) => { if (NAMES.includes(e.detail)) lines[e.detail]._ack(); });
  document.addEventListener("mintsight:hello", (e) => { if (NAMES.includes(e.detail) && ours()) lines[e.detail]._offer(); });
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source === window && d?.source === "mintsight-sealed" && d.to === "cs" && NAMES.includes(d.ch)) lines[d.ch]._receive(d);
  });
  for (const name of NAMES) lines[name]._offer();

  globalThis.MS_CHANNEL = lines;
})();
