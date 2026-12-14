// Runs on Mintsight's signing page (https://mintsight.fun/sign) only. Wallets such as
// Phantom, Backpack and Solflare reach web pages, never Mintsight's own side panel, so
// when no X tab can do it the panel opens this small page in its own window and asks it
// to list, connect or sign, the same way it asks an X tab (content.js). The page itself
// has no script: this content script writes its status, and wallet.js (page world, over
// the sealed line in channel.js) talks to the wallet. Every signature is still approved
// by the user in the wallet's own window. Nothing is sent from here: the signed swap goes
// back to the panel, which hands it to Jupiter.
(() => {
  if (globalThis.__mintsightSigner) return;
  globalThis.__mintsightSigner = true;

  const say = (text, tone = "") => {
    const s = document.getElementById("status");
    if (!s) return;
    s.textContent = text;
    s.dataset.tone = tone;
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => say("Ready. Mintsight will ask your wallet here."), { once: true });
  else say("Ready. Mintsight will ask your wallet here.");
  // A connect or a swap is over: the background closes this window a moment later (only a
  // window it can see Mintsight opened for this), even if the toolbar pop-up has closed.
  const done = () => chrome.runtime.sendMessage({ type: "signerDone" }).catch(() => {});

  let seq = 0;
  function walletAsk(op, args = {}, ms = 120_000) {
    const line = globalThis.MS_CHANNEL?.wallet;
    if (!line?.open) return Promise.resolve({ ok: false, error: "Mintsight can't reach wallets on this page. Close this window and try again." });
    const id = `s${++seq}-${crypto.randomUUID()}`;
    return new Promise((resolve) => {
      const done = (r) => { clearTimeout(t); stop(); resolve(r); };
      const stop = line.listen((d) => { if (d?.id === id) done(d); });
      const t = setTimeout(() => done({ ok: false, error: op === "list" ? "Mintsight can't see wallets on this page." : "The wallet didn't answer." }), ms);
      line.post({ ...args, id, op });
    });
  }
  const remember = (w) => chrome.storage.local.set({ wallet: w.name, walletAddress: w.address, walletKind: "" }).catch(() => {});
  const finish = (r, okText) => {
    if (r?.ok) say(okText, "ok");
    else say(r?.rejected ? "Cancelled in the wallet. Nothing was signed." : r?.error || "The wallet didn't answer.", r?.rejected ? "" : "warn");
    return r;
  };

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return false; // Mintsight's own pages only
    if (msg?.type === "signerPing") { reply({ ok: true }); return false; }
    if (msg?.type === "walletList") {
      walletAsk("list", {}, 4000).then((r) => reply(r.ok ? { ok: true, data: { wallets: r.data, connected: null } } : r));
      return true;
    }
    if (msg?.type === "walletConnect" && typeof msg.name === "string") {
      const name = msg.name.slice(0, 40);
      say(`Approve the connection in ${name}…`);
      walletAsk("connect", { name }).then((r) => {
        // Kept here too, so the connection holds even if the toolbar pop-up closed meanwhile.
        if (r.ok && r.data?.address) remember(r.data);
        reply(finish(r, `${name} is connected. This window closes by itself.`));
        done();
      });
      return true;
    }
    if (msg?.type === "walletSign" && typeof msg.transaction === "string" && typeof msg.address === "string") {
      (async () => {
        const { wallet: name, walletKind: kind } = await chrome.storage.local.get({ wallet: "", walletKind: "" }).catch(() => ({}));
        if (!name || kind === "mintsight") return { ok: false, error: "No browser wallet is connected. Connect one from the panel." };
        // This site may not be trusted by the wallet yet: a silent connect first, then the
        // wallet's own connect window (once). It must be the same account the panel chose.
        let w = await walletAsk("restore", { name }, 5000);
        if (!w.ok || !w.data?.address) {
          say(`Approve the connection in ${name}, then the swap…`);
          w = await walletAsk("connect", { name });
          if (!w.ok) return w;
        }
        if (w.data?.address !== msg.address) return { ok: false, error: `${name} is on a different account here than the one connected in Mintsight. Switch accounts in ${name} or connect again from the panel.` };
        say(`Approve the swap in ${name}…`);
        return walletAsk("sign", { name, address: msg.address, transaction: msg.transaction });
      })().then((r) => { reply(finish(r, "Signed. Mintsight is sending the swap. This window closes by itself.")); done(); });
      return true;
    }
    return false;
  });
})();
