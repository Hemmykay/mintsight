// Mintsight content script for X.
// 1. Finds $TICKERs and Solana mint addresses in posts as they scroll into view.
// 2. Asks the background worker (CoinGecko) which ones are real Solana tokens and
//    highlights those, without touching X's DOM (CSS Custom Highlight API).
// 3. On hover, opens a card: which token with this ticker came first, the copycats,
//    the launchpad, the deployer, safety checks, and Trade on links.
(() => {
  if (self.MS_LOADED) return;
  self.MS_LOADED = true;

  const F = self.MSFormat;
  let settings = { ...self.MS_DEFAULTS };
  // A display setting counts only while Mintsight is switched on (the toolbar menu's switch).
  const isOn = () => settings.enabled !== false;
  // Hover-only loading: on the free Demo plan, and through Mintsight's shared proxy.
  const lean = () => (settings.cgApiKey ? settings.cgPlan === "demo" : !!self.MS_PROXY?.url);
  const on = (k) => isOn() && !!settings[k];
  chrome.storage.sync.get(self.MS_DEFAULTS).then((s) => {
    settings = { ...settings, ...s };
    if (!on("highlight")) clearHighlights();
  }, () => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    for (const [k, { newValue }] of Object.entries(changes)) settings[k] = newValue;
    if ("enabled" in changes) {
      if (isOn()) { rescanAll(); repaint(); applyChips(); }
      else { close(); clearHighlights(); undoAllChips(); paintCashtags(); unhideXCard(); }
      return;
    }
    if ("highlight" in changes) on("highlight") ? repaint() : (clearHighlights(), paintCashtags());
    if ("replaceAddresses" in changes) on("replaceAddresses") ? applyChips() : undoAllChips();
    if ("openTrade" in changes || "walletBuy" in changes) autoTrade();
    if ("cgApiKey" in changes) { tickerState.clear(); mintState.clear(); reports.clear(); rescanAll(); }
  });

  // After the extension is reloaded, scripts in open tabs lose their connection
  // and sendMessage throws. Report that instead of failing silently.
  const STALE = "Mintsight was updated. Refresh this page to use it.";
  function send(msg) {
    try {
      if (!chrome.runtime?.id) throw new Error(STALE);
      return chrome.runtime.sendMessage(msg).then(
        (r) => r || { ok: false, error: "No answer from Mintsight." },
        () => ({ ok: false, error: chrome.runtime?.id ? "Couldn't reach Mintsight's background worker." : STALE })
      );
    } catch {
      return Promise.resolve({ ok: false, code: "stale", error: STALE });
    }
  }

  // ---- patterns ------------------------------------------------------------
  const MINT_ONLY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  const CASHTAG_RE = /\$[A-Za-z][A-Za-z0-9_]{1,11}(?![A-Za-z0-9_])/g;
  const MINT_RE = /(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/g;
  const EVM_RE = /0x[a-fA-F0-9]{40}/;
  const IS_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  // Where post text lives on X. The older layout marks it with data-testid; the newer
  // layout (rolled out late 2026) has none, and post text is the <div dir="auto" lang="…">
  // inside an <article> (the author's name has dir="auto" but no lang). A translated post
  // ("Translated from Japanese") has no lang: its text is the <div dir="auto"> that keeps line
  // breaks (whitespace-pre-wrap); the name is truncated on one line instead.
  const CONTAINERS = [
    '[data-testid="tweetText"]',
    '[data-testid="UserDescription"]',
    '[data-testid="UserName"]',
    'article [dir="auto"][lang]',
    'article div[dir="auto"].whitespace-pre-wrap',
  ].join(", ");

  // ---- page highlight --------------------------------------------------------

  const canHighlight = typeof Highlight === "function" && !!CSS.highlights;
  const hlFound = canHighlight ? new Highlight() : null; // verdict not known yet
  const hlOrig = canHighlight ? new Highlight() : null;
  const hlCopy = canHighlight ? new Highlight() : null;
  const hlPicked = canHighlight ? new Highlight() : null;
  if (canHighlight) {
    CSS.highlights.set("mintsight", hlFound);
    CSS.highlights.set("mintsight-orig", hlOrig);
    CSS.highlights.set("mintsight-copy", hlCopy);
    CSS.highlights.set("mintsight-picked", hlPicked);
    const pageSheet = new CSSStyleSheet();
    pageSheet.replaceSync(self.MS_PAGE_CSS);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, pageSheet];
  }

  // The card's fonts, bundled with the extension (never fetched from Google on x.com).
  // Registered on the document because a shadow root ignores @font-face. A missing
  // file only means the card falls back to system fonts.
  // Variable fonts: one file covers every weight.
  const FONTS = [
    ["Mintsight Gabarito", "gabarito.woff2", { weight: "500 800" }],
    ["Mintsight Figtree", "figtree.woff2", { weight: "400 700" }],
    ["Mintsight Mono", "jetbrains-mono.woff2", { weight: "400 600" }],
  ];
  let fontsLoaded = false;
  function loadFonts() {
    if (fontsLoaded || !document.fonts || !chrome.runtime?.getURL) return;
    fontsLoaded = true;
    for (const [family, file, desc] of FONTS) {
      const face = new FontFace(family, `url(${chrome.runtime.getURL(`fonts/${file}`)})`, { display: "swap", ...desc });
      face.load().then(() => document.fonts.add(face), () => {});
    }
  }

  // Every token mention found on the page.
  // { node, start, end, kind: "ticker"|"mint", value, picked: mint|null, range }
  let items = [];
  const itemsByNode = new WeakMap();
  const tickerState = new Map(); // SYMBOL -> "pending" | "yes" | "no"
  const mintState = new Map(); // mint -> "pending" | "yes" | "no"
  const mintInfo = new Map(); // mint -> { symbol, name, image }
  // Verdict tones learned from reports: "orig" (first or only), "copy" (copycat), or none.
  const toneByMint = new Map();
  const toneByTicker = new Map(); // SYMBOL -> tone of the token a plain cashtag resolves to
  const toneOf = (tag) => (tag === "original" || tag === "only" || tag === "first" ? "orig" : tag === "copycat" ? "copy" : null);
  const toneFor = (it) => (it.picked ? toneByMint.get(it.picked) : it.kind === "mint" ? toneByMint.get(it.value) : toneByTicker.get(it.value));

  const isConfirmed = (it) =>
    it.offChain ? false : it.picked ? mintState.get(it.picked) === "yes" : it.kind === "mint" ? mintState.get(it.value) === "yes" : tickerState.get(it.value) === "yes";

  function repaint() {
    if (canHighlight) clearHighlights();
    if (on("highlight")) {
      for (const it of items) {
        if (!isConfirmed(it)) continue;
        prefetch(it);
        if (it.anchor || !canHighlight) continue; // a cashtag link becomes a pill instead
        const tone = toneFor(it);
        (it.picked && !it.xPick ? hlPicked : tone === "orig" ? hlOrig : tone === "copy" ? hlCopy : hlFound).add(it.range);
      }
    }
    paintCashtags();
    autoTrade();
  }

  // A confirmed cashtag link becomes a pill: the coin of the token it stands for (the one
  // the author picked, or else the one Mintsight resolves the ticker to) and $SYM, ringed
  // in the verdict's colour. Only attributes and a ::before: X's own nodes stay as they are.
  const tickerMint = new Map(); // SYMBOL -> mint a plain cashtag resolves to
  function unpill(a) {
    delete a.dataset.msTone; delete a.dataset.msLogo; delete a.dataset.msMc;
    a.style.removeProperty("--ms-logo");
  }
  function paintCashtags() {
    for (const it of items) {
      const a = it.anchor;
      if (!a?.isConnected) continue;
      const mint = on("highlight") && isConfirmed(it) ? it.picked || tickerMint.get(it.value) : null;
      if (!mint) { if (a.dataset.msTone) unpill(a); continue; }
      const tone = it.picked && !it.xPick ? "picked" : toneFor(it) || "unknown";
      if (a.dataset.msTone !== tone) a.dataset.msTone = tone;
      const mc = capByMint.get(mint);
      if (mc && a.dataset.msMc !== mc) a.dataset.msMc = mc;
      else if (!mc && a.dataset.msMc) delete a.dataset.msMc;
      if (a.dataset.msLogo === mint) continue;
      logoFor(mint).then((src) => {
        if (!src || !a.isConnected || !a.dataset.msTone) return;
        a.style.setProperty("--ms-logo", `url("${src}")`);
        a.dataset.msLogo = mint;
      });
    }
  }
  function clearHighlights() {
    for (const h of [hlFound, hlOrig, hlCopy, hlPicked]) h?.clear();
  }

  // On a paid plan there is room to load reports ahead of hovering, so highlights and
  // chips show original / copycat right away. On Demo this happens on hover only.
  const prefetched = new Set();
  const prefetchQueue = [];
  let prefetchBusy = 0;
  function prefetch(it) {
    if (lean()) return;
    const q = requestFor(it);
    const k = reqKey(q);
    if (prefetched.has(k)) return;
    prefetched.add(k);
    prefetchQueue.push(q);
    pumpPrefetch();
  }
  function pumpPrefetch() {
    while (prefetchBusy < 2 && prefetchQueue.length) {
      prefetchBusy++;
      fetchReport(prefetchQueue.shift()).finally(() => { prefetchBusy--; pumpPrefetch(); });
    }
  }

  // X's theme, for the in-page chip colours.
  function markTheme() {
    const t = themeName();
    if (document.documentElement.dataset.mintsightTheme !== t) document.documentElement.dataset.mintsightTheme = t;
  }

  // ---- X's answer for a cashtag ---------------------------------------------------
  // X resolves every $TICKER to one asset (BTC -> Bitcoin, xSOL -> a Solana mint).
  // xhook.js, in X's page, passes on the answers X fetches for its own hover card.
  // Mintsight follows them: an asset on another chain is left to X, and a Solana
  // asset is used exactly, instead of Mintsight's own guess. The answers are kept
  // for a day, so a symbol X has answered once is handled before any hover.
  const X_TTL = 24 * 3_600_000;
  const xAsset = new Map(); // SYMBOL -> { solana, mint, name, logo, at }
  const xWaiters = new Map(); // SYMBOL -> [resolve]
  const hookAlive = () => !!globalThis.MS_CHANNEL?.x.open;
  chrome.storage.local.get({ xCashtags: {} }).then(({ xCashtags }) => {
    for (const [sym, a] of Object.entries(xCashtags || {})) if (Date.now() - a.at < X_TTL && !xAsset.has(sym)) xAsset.set(sym, a);
    if (xAsset.size) { for (const it of items) applyX(it); repaint(); }
  }, () => {});
  let xSaveTimer = null;
  function saveX() {
    xSaveTimer ||= setTimeout(() => {
      xSaveTimer = null;
      const out = {};
      for (const [k, v] of xAsset) if (Date.now() - v.at < X_TTL) out[k] = v;
      chrome.storage.local.set({ xCashtags: out }).catch(() => {});
    }, 1000);
  }
  // Sets it.picked / it.offChain from X's answer. A mint in the link itself wins.
  // A coin X places on its own chain ($ZEC, $HYPE) still counts when it has a verified
  // version on Solana (bridged): the cashtag then stands for that token.
  function applyX(it) {
    if (it.kind !== "ticker" || (it.picked && !it.xPick)) return false;
    const a = xAsset.get(it.value);
    if (!a) return false;
    if (!a.solana && a.bridge === undefined) findBridge(it.value);
    const mint = a.solana ? a.mint : a.bridge || null;
    it.offChain = !mint;
    it.picked = mint;
    it.xPick = !!mint;
    it.bridged = !a.solana && !!mint;
    if (it.picked) queueCheck(it);
    return true;
  }

  // CoinGecko's answer for a top-250 coin's ticker ($ETH is Ethereum, $TRUMP is Official
  // Trump): used like X's, so a same-ticker meme is never shown in the coin's place. X's
  // own answer, when it comes, replaces it.
  function topCoin(sym, t) {
    const had = xAsset.get(sym);
    if (had && had.by !== "cg") return;
    const mint = t.address || null;
    xAsset.set(sym, {
      solana: t.top.solana, mint: t.top.solana ? mint : null, name: String(t.top.name || "").slice(0, 80), logo: null,
      at: Date.now(), kind: "crypto", bridge: t.top.solana ? undefined : t.top.bridge || null, by: "cg", rank: t.top.rank || null,
    });
    if (mint) mintState.set(mint, "yes");
    saveX();
    for (const it of items) applyX(it);
  }

  // The Solana version of a coin X places on another chain, asked once per symbol.
  // A miss is remembered with X's answer; a failed lookup is tried again a minute later.
  const bridgeAsks = new Map(); // SYMBOL -> Promise
  const bridgeFailed = new Map(); // SYMBOL -> when the last lookup failed
  const bridgeName = new Map(); // mint -> { name, by, rank }: the coin behind the pick ("Zcash"), for the card
  function findBridge(sym) {
    const a = xAsset.get(sym);
    if (!a || a.solana || a.kind === "other" || a.bridge !== undefined || !isOn()) return Promise.resolve();
    if (Date.now() - (bridgeFailed.get(sym) || 0) < 60_000) return Promise.resolve();
    if (!bridgeAsks.has(sym)) {
      bridgeAsks.set(sym, send({ type: "solanaVersion", symbol: sym }).then((r) => {
        bridgeAsks.delete(sym);
        const cur = xAsset.get(sym);
        if (!cur || cur.solana) return;
        if (!r.ok) { bridgeFailed.set(sym, Date.now()); return; }
        const t = r.data;
        cur.bridge = t?.address || null;
        if (t) {
          // Jupiter verified it: no need to ask CoinGecko whether it's a token.
          mintState.set(t.address, "yes");
          if (!mintInfo.get(t.address)?.image) mintInfo.set(t.address, { symbol: t.symbol, name: t.name, image: t.image });
        }
        saveX();
        for (const it of items) applyX(it);
        repaint();
      }));
    }
    return bridgeAsks.get(sym);
  }
  // X's answers arrive only over Mintsight's sealed line (channel.js): another script
  // on the page can't make a cashtag point to a token of its choosing.
  globalThis.MS_CHANNEL?.x.listen((d) => {
    if (d?.type !== "cashtag" || typeof d.symbol !== "string") return;
    const a = d.asset || {};
    const sym = d.symbol.toUpperCase();
    const solana = !!a.solana && MINT_ONLY_RE.test(a.mint || "");
    const old = xAsset.get(sym);
    xAsset.set(sym, {
      solana, mint: solana ? a.mint : null, name: String(a.name || "").slice(0, 80), logo: a.logo || null, at: Date.now(),
      kind: a.kind === "other" ? "other" : "crypto",
      bridge: !solana && old && !old.solana ? old.bridge : undefined, // a Solana version found earlier
    });
    saveX();
    if (solana && !mintInfo.has(a.mint)) mintInfo.set(a.mint, { symbol: a.ticker || d.symbol, name: a.name, image: a.logo || null });
    const settled = () => {
      for (const it of items) applyX(it);
      repaint();
      const now = xAsset.get(sym);
      if (now && !now.solana && !now.bridge) unhideXCard(); // another chain, no Solana version: X's card is the right one
      for (const resolve of xWaiters.get(sym) || []) resolve();
      xWaiters.delete(sym);
    };
    if (solana) settled();
    else findBridge(sym).then(settled);
  });
  function waitForX(sym, ms) {
    if (xAsset.has(sym) || !hookAlive()) return Promise.resolve();
    return new Promise((resolve) => {
      (xWaiters.get(sym) || xWaiters.set(sym, []).get(sym)).push(resolve);
      setTimeout(resolve, ms);
    });
  }

  // ---- Smart Cashtags --------------------------------------------------------
  // On X, the author of a post can pick the exact asset behind a cashtag. When the
  // link carries a Solana mint, that is the token they meant: use it as is. When it
  // points to another chain, the cashtag is out of scope (Mintsight is Solana only).
  function pickedAsset(anchor) {
    if (!anchor) return null;
    const blobs = [];
    for (const el of [anchor, ...anchor.querySelectorAll("*")]) for (const at of el.attributes) if (at.name !== "style" && !at.name.startsWith("data-ms")) blobs.push(at.value); // skip what Mintsight set
    let text = blobs.join(" ");
    try { text = decodeURIComponent(text); } catch {}
    if (EVM_RE.test(text)) return { chain: "other" };
    const sol = text.match(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/);
    if (sol) return { chain: "solana", mint: sol[0] };
    return postPick(anchor);
  }
  // The cashtag link itself can be a plain "$PUMP" search while the post carries X's
  // asset card for it, which links to "$PUMP OR solana:<mint>": that card is the author's
  // pick (X follows it when the cashtag is clicked; its hover card doesn't).
  function postPick(anchor) {
    const post = anchor.closest("article");
    const sym = anchor.textContent.trim().replace(/^\$/, "").toUpperCase();
    if (!post || !sym) return null;
    for (const a of post.querySelectorAll('a[href*="OR"]')) {
      let href = a.getAttribute("href") || "";
      try { href = decodeURIComponent(href.replace(/\+/g, " ")); } catch { continue; }
      const m = href.match(/[?&]q=\$([^\s&]+) OR ([a-z0-9_-]+):([^\s&]+)/i);
      if (!m || m[1].toUpperCase() !== sym) continue;
      if (m[2].toLowerCase() !== "solana") return { chain: "other" };
      if (MINT_ONLY_RE.test(m[3])) return { chain: "solana", mint: m[3] };
    }
    return null;
  }
  // Looks again when the pointer reaches a cashtag: X's asset card can render after the text.
  function refreshPick(it) {
    if (it.kind !== "ticker" || !it.anchor || (it.picked && !it.xPick)) return;
    const a = pickedAsset(it.anchor);
    if (a?.chain === "other" && !it.offChain) { it.offChain = true; it.picked = null; repaint(); }
    if (a?.mint && a.mint !== it.picked) {
      Object.assign(it, { picked: a.mint, xPick: false, bridged: false, offChain: false });
      queueCheck(it);
      repaint();
    }
  }
  // "$TICKER" with an address right after it ("$LAUNCHY 0x0366…", "$WIF CA: EKpQ…") names
  // that token. Another chain's address (0x…: Ethereum, Base, Starknet, …) means the
  // cashtag isn't a Solana token, so it's left to X; these are returned, to be dropped.
  // A Solana mint is the author's pick, as when they pick it through X.
  const OTHER_CHAIN_ADDR = /0x[0-9a-fA-F]{40,64}(?![0-9a-fA-F])/;
  const NEAR = 40; // how far after the cashtag the address may start
  function addressAfter(found, text) {
    const tickers = found.filter((it) => it.kind === "ticker").sort((a, b) => a.at - b.at);
    const drop = [];
    tickers.forEach((it, i) => {
      if (it.picked && !it.xPick) return; // the author already picked it through X
      const from = it.at + it.end - it.start;
      const tail = text.slice(from, Math.min(tickers[i + 1]?.at ?? text.length, from + NEAR + 70));
      const other = tail.search(OTHER_CHAIN_ADDR);
      MINT_RE.lastIndex = 0;
      const sol = MINT_RE.exec(tail);
      if (other >= 0 && other <= NEAR && (!sol || other < sol.index)) drop.push(it);
      else if (sol && sol.index <= NEAR) Object.assign(it, { picked: sol[0], xPick: false });
    });
    return drop;
  }
  const isCashtagLink = (a) => !!a && /[?&]q=(%24|\$)|cashtag/i.test(a.getAttribute("href") || "");

  // ---- scanning --------------------------------------------------------------

  const scanned = new WeakMap(); // container -> text it had when scanned

  function scanContainer(el) {
    const text = el.textContent;
    if (scanned.get(el) === text) return;
    scanned.set(el, text);

    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const found = [];
    const parts = []; // the post's text, node by node, to read what follows each cashtag
    let pos = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      // A chip Mintsight made from an address isn't scanned again, but its address still
      // counts as text after a cashtag (spaced, so it reads as a word of its own).
      if (node.parentElement?.closest(".mintsight-chip")) { parts.push(` ${node.data}`); pos += node.data.length + 1; continue; }
      const s = node.data;
      const base = pos;
      parts.push(s);
      pos += s.length;
      if (s.length < 3) continue;
      const list = [];
      for (const re of [CASHTAG_RE, MINT_RE]) {
        re.lastIndex = 0;
        for (let m; (m = re.exec(s)); ) {
          const kind = re === CASHTAG_RE ? "ticker" : "mint";
          const anchor = node.parentElement?.closest("a");
          let picked = null;
          if (kind === "ticker" && isCashtagLink(anchor)) {
            const asset = pickedAsset(anchor);
            if (asset?.chain === "other") continue; // tagged to another chain
            picked = asset?.mint || null;
          }
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          const link = kind === "ticker" && isCashtagLink(anchor) ? anchor : null;
          list.push({ node, start: m.index, end: m.index + m[0].length, at: base + m.index, kind, value: kind === "ticker" ? m[0].slice(1).toUpperCase() : m[0], picked, range, anchor: link });
        }
      }
      if (list.length) {
        itemsByNode.set(node, list);
        found.push(...list);
      }
    }
    for (const it of addressAfter(found, parts.join(""))) {
      found.splice(found.indexOf(it), 1);
      const list = itemsByNode.get(it.node);
      list.splice(list.indexOf(it), 1);
      if (!list.length) itemsByNode.delete(it.node);
    }
    // Replace this post's earlier finds rather than adding to them.
    items = items.filter((it) => it.node.isConnected && !el.contains(it.node)).concat(found);
    if (!found.length) return;
    for (const it of found) if (!applyX(it)) queueCheck(it);
    repaint();
    applyChips();
  }

  // Only scan posts that are on screen (or nearly).
  const visibility = new IntersectionObserver(
    (entries) => entries.forEach((e) => e.isIntersecting && scanContainer(e.target)),
    { rootMargin: "400px 0px" }
  );
  const watched = new WeakSet();
  function watchContainers(root) {
    const list = root.matches?.(CONTAINERS) ? [root] : [...(root.querySelectorAll?.(CONTAINERS) || [])];
    for (const el of list) {
      // Scan only the outermost match, so no text is scanned twice.
      if (el.parentElement?.closest(CONTAINERS)) continue;
      if (watched.has(el)) {
        scanned.get(el) !== el.textContent && scanContainer(el);
        continue;
      }
      watched.add(el);
      visibility.observe(el);
    }
  }
  function rescanAll() {
    items = [];
    document.querySelectorAll(CONTAINERS).forEach((el) => scanned.delete(el));
    watchContainers(document.body);
    document.querySelectorAll(CONTAINERS).forEach((el) => {
      if (el.parentElement?.closest(CONTAINERS)) return; // outermost only
      const r = el.getBoundingClientRect();
      if (r.bottom > -400 && r.top < innerHeight + 400) scanContainer(el);
    });
  }

  let mutationTimer = null;
  function onMutations(records) {
    for (const rec of records) if (rec.type === "characterData" && chipGroups.has(rec.target)) undoChips(rec.target);
    if (mutationTimer) return;
    mutationTimer = setTimeout(() => {
      mutationTimer = null;
      watchContainers(document.body);
    }, 250);
  }
  const pageObserver = new MutationObserver(onMutations);
  pageObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  watchContainers(document.body);
  markTheme();
  setInterval(markTheme, 5000);

  // ---- checking finds against CoinGecko --------------------------------------

  let noKey = false;
  const tickerQueue = [];
  let tickerBusy = 0;
  let mintQueue = new Set();
  let mintTimer = null;

  function queueCheck(it) {
    if (!isOn()) return; // switched off: no lookups
    const mint = it.picked || (it.kind === "mint" ? it.value : null);
    if (mint) {
      if (!mintState.has(mint)) {
        mintState.set(mint, "pending");
        mintQueue.add(mint);
        mintTimer ||= setTimeout(flushMints, 400);
      }
      return;
    }
    if (!tickerState.has(it.value)) {
      tickerState.set(it.value, "pending");
      tickerQueue.push(it.value);
      pumpTickers();
    }
  }

  async function flushMints() {
    mintTimer = null;
    const batch = [...mintQueue];
    mintQueue = new Set();
    if (!batch.length || noKey) return;
    const r = await send({ type: "mintsThatAreTokens", addresses: batch });
    if (!r.ok) return handleCheckError(r, () => batch.forEach((m) => mintState.delete(m)));
    for (const m of batch) {
      mintState.set(m, r.data[m] ? "yes" : "no");
      if (r.data[m]) mintInfo.set(m, r.data[m]);
    }
    repaint();
    applyChips();
  }

  async function pumpTickers() {
    while (tickerBusy < 3 && tickerQueue.length && !noKey) {
      const sym = tickerQueue.shift();
      tickerBusy++;
      send({ type: "tickerExists", symbol: sym }).then((r) => {
        tickerBusy--;
        if (!r.ok) handleCheckError(r, () => tickerState.delete(sym));
        else {
          tickerState.set(sym, r.data?.address ? "yes" : "no");
          if (r.data?.top) topCoin(sym, r.data);
          if (r.data?.address) {
            if (!tickerMint.has(sym)) tickerMint.set(sym, r.data.address);
            if (!mintInfo.has(r.data.address)) mintInfo.set(r.data.address, { symbol: r.data.symbol, name: r.data.name, image: r.data.image });
          }
          repaint();
        }
        pumpTickers();
      });
    }
  }

  function handleCheckError(r, undo) {
    undo();
    if (r.code === "no_key") noKey = true; // stop checking until a key is added
  }

  // ---- address chips ------------------------------------------------------------
  // A contract address in a post becomes [logo] $TICKER. X renders posts with React,
  // so the address's text node is never moved or wrapped: it is split in place and
  // keeps the text before the address, and the chip and the rest of the text are
  // inserted after it. If X rewrites that text node, the inserted nodes are removed
  // again and the post is rescanned.
  const chipGroups = new Map(); // React's text node -> nodes Mintsight inserted after it
  const logoCache = new Map(); // mint -> Promise<dataUrl|null>

  function logoFor(mint) {
    // The token's own onchain logo, or CoinGecko's when that can't be read.
    // Asked again only if a CoinGecko fallback has turned up since a miss.
    const fallback = mintInfo.get(mint)?.image || null;
    const hit = logoCache.get(mint);
    if (hit && (hit.fallback || !fallback)) return hit.promise;
    const promise = send({ type: "logo", mint, fallback }).then((r) => (r.ok ? r.data : null));
    logoCache.set(mint, { fallback, promise });
    return promise;
  }

  function makeChip(mint, prefix = "") {
    const info = mintInfo.get(mint) || {};
    const sym = (info.symbol || "?").replace(/^\$/, "");
    const chip = document.createElement("span");
    chip.className = "mintsight-chip";
    chip.dataset.mint = mint;
    chip.title = `${info.name || sym} · ${mint}\nClick to copy the address`;
    const dot = document.createElement("span");
    dot.className = "ms-chip-logo"; // the greyed Mintsight eye until the logo loads
    const label = document.createElement("span");
    label.className = "ms-chip-label";
    label.textContent = `$${sym}`;
    // The address stays in the post invisibly, so copying the post's text keeps it.
    const addr = document.createElement("span");
    addr.className = "ms-chip-addr";
    addr.textContent = prefix + mint; // as posted, e.g. "solana:<address>"
    chip.append(dot, label, addr);
    paintChip(chip);
    logoFor(mint).then((src) => {
      if (!src) return;
      const img = document.createElement("img");
      img.className = "ms-chip-logo";
      img.alt = "";
      img.src = src;
      dot.replaceWith(img);
    });
    return chip;
  }

  // The ring says original (mint) or copy (amber); the tooltip says it in words.
  function paintChip(chip) {
    const tone = toneByMint.get(chip.dataset.mint);
    chip.classList.toggle("ms-orig", tone === "orig");
    chip.classList.toggle("ms-copy", tone === "copy");
    const mc = capByMint.get(chip.dataset.mint);
    if (mc) chip.dataset.msMc = mc; else delete chip.dataset.msMc;
    const info = mintInfo.get(chip.dataset.mint) || {};
    const word = tone === "orig" ? "Original" : tone === "copy" ? "Likely a copy" : "";
    chip.title = `${[info.name, word].filter(Boolean).join(" · ") || "Token"}\n${chip.dataset.mint}\nClick to copy the address`;
  }
  function paintChips() {
    document.querySelectorAll(".mintsight-chip").forEach(paintChip);
  }

  function applyChips() {
    if (!on("replaceAddresses")) return;
    const byNode = new Map();
    for (const it of items) {
      if (it.kind !== "mint" || mintState.get(it.value) !== "yes" || !it.node.isConnected) continue;
      if (it.node.parentElement?.closest("a, .mintsight-chip")) continue; // leave links alone
      if (it.node.data.slice(it.start, it.end) !== it.value) continue; // text changed since the scan
      (byNode.get(it.node) || byNode.set(it.node, []).get(it.node)).push(it);
    }
    for (const [node, list] of byNode) {
      const inserted = chipGroups.get(node) || [];
      // Right to left, so earlier offsets stay valid while splitting.
      for (const it of list.sort((a, b) => b.start - a.start)) {
        // "solana:<address>" (a Solana URI, as some bots post it): the chip takes the prefix too.
        const prefix = (/solana:$/i.exec(node.data.slice(Math.max(0, it.start - 7), it.start)) || [""])[0];
        const rest = node.splitText(it.end); // node keeps text up to the end of the address
        const addressNode = node.splitText(it.start - prefix.length); // node keeps the text before it
        const chip = makeChip(it.value, prefix);
        addressNode.replaceWith(chip);
        inserted.unshift(chip, rest);
      }
      chipGroups.set(node, inserted);
      items = items.filter((x) => x.node !== node);
      itemsByNode.delete(node);
    }
    if (byNode.size) {
      // Splitting changed those text nodes; that was Mintsight, not X rewriting them.
      const others = pageObserver.takeRecords().filter((rec) => !(rec.type === "characterData" && chipGroups.has(rec.target)));
      if (others.length) onMutations(others);
      repaint();
    }
  }

  // Put the original text back into React's node and remove what Mintsight added.
  function undoChips(node, restore = false) {
    const inserted = chipGroups.get(node);
    chipGroups.delete(node);
    if (!inserted) return;
    let text = "";
    for (const n of inserted) {
      text += n.nodeType === Node.TEXT_NODE ? n.data : n.querySelector?.(".ms-chip-addr")?.textContent || n.dataset?.mint || "";
      n.remove();
    }
    if (restore && node.isConnected) node.data += text;
    let box = node.parentElement?.closest(CONTAINERS);
    while (box?.parentElement?.closest(CONTAINERS)) box = box.parentElement.closest(CONTAINERS);
    if (box) { scanned.delete(box); scanContainer(box); }
  }
  function undoAllChips() {
    for (const node of [...chipGroups.keys()]) undoChips(node, true);
  }
  // Drop records of posts that have left the page.
  setInterval(() => { for (const node of chipGroups.keys()) if (!node.isConnected) chipGroups.delete(node); }, 30_000);

  // Clicking a chip copies the address instead of opening the post.
  window.addEventListener("click", (e) => {
    const chip = e.target instanceof Element && e.target.closest(".mintsight-chip");
    if (!chip) return;
    e.preventDefault();
    e.stopPropagation();
    navigator.clipboard.writeText(chip.dataset.mint).then(() => showCopied(chip), () => {});
  }, true);

  // "Copied" replaces the label (and a check replaces the logo) for a moment,
  // in green, without the market cap.
  function showCopied(chip) {
    if (chip.classList.contains("ms-copied")) return;
    const label = chip.querySelector(".ms-chip-label");
    const logo = chip.querySelector(".ms-chip-logo");
    const before = label.textContent;
    chip.classList.add("ms-copied");
    label.textContent = "Copied";
    const check = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    check.setAttribute("viewBox", "0 0 24 24");
    check.setAttribute("class", "ms-chip-check");
    check.innerHTML = '<path d="M5 12.5l4.5 4.5L19 7.5"/>';
    logo?.replaceWith(check);
    setTimeout(() => {
      label.textContent = before;
      if (logo) check.replaceWith(logo);
      chip.classList.remove("ms-copied");
    }, 1200);
  }

  // ---- hover -----------------------------------------------------------------

  const host = document.createElement("mintsight-card");
  host.style.cssText = "all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0;";
  const shadow = host.attachShadow({ mode: "open" });
  const cardSheet = new CSSStyleSheet();
  cardSheet.replaceSync(self.MS_CARD_CSS);
  shadow.adoptedStyleSheets = [cardSheet];
  const layer = document.createElement("div");
  shadow.append(layer);
  const mount = () => { loadFonts(); host.isConnected || document.body.append(host); };

  let openKey = null, pendingKey = null, openTimer = null, closeTimer = null, requestId = 0, anchorRect = null;
  const clear = (t) => t && clearTimeout(t);

  function close() {
    clear(closeTimer); closeTimer = null;
    clear(openTimer);
    openKey = pendingKey = null;
    requestId++;
    layer.replaceChildren();
  }

  function itemAt(x, y) {
    const caret = document.caretRangeFromPoint?.(x, y);
    const node = caret?.startContainer;
    if (!node || node.nodeType !== Node.TEXT_NODE) return null;
    const list = itemsByNode.get(node);
    if (!list) return null;
    for (const it of list) {
      if (caret.startOffset < it.start || caret.startOffset > it.end) continue;
      const rect = [...it.range.getClientRects()].find((r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2);
      if (rect) return { it, rect };
    }
    return null;
  }

  let last = null, queued = false;
  function trackPointer(e) {
    const chip = e.target instanceof Element ? e.target.closest(".mintsight-chip") : null;
    last = { x: e.clientX, y: e.clientY, buttons: e.buttons, onCard: e.composedPath().includes(host), chip };
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; onPointer(last); });
  }
  document.addEventListener("mousemove", trackPointer, { passive: true });

  function onPointer(p) {
    if (!isOn()) return;
    if (p.onCard) { clear(closeTimer); closeTimer = null; clear(openTimer); pendingKey = null; return; }
    if (p.buttons) return;
    const hit = p.chip?.isConnected
      ? { it: { kind: "mint", value: p.chip.dataset.mint, picked: null }, rect: p.chip.getBoundingClientRect(), el: p.chip }
      : itemAt(p.x, p.y);
    if (hit) refreshPick(hit.it);
    // Open on confirmed tokens, and on unchecked ones too (the card explains a missing key).
    const usable = hit && (isConfirmed(hit.it) || noKey || (hit.it.picked ? mintState.get(hit.it.picked) : hit.it.kind === "mint" ? mintState.get(hit.it.value) : tickerState.get(hit.it.value)) === "pending");
    if (!usable) {
      clear(openTimer); pendingKey = null;
      if (openKey && !closeTimer) closeTimer = setTimeout(close, 250);
      return;
    }
    clear(closeTimer); closeTimer = null;
    const key = `${hit.it.picked || hit.it.value}@${Math.round(hit.rect.left)},${Math.round(hit.rect.top)}`;
    if (key === openKey || key === pendingKey) return;
    pendingKey = key;
    clear(openTimer);
    const req = requestFor(hit.it);
    fetchReport(req); // start loading while the pointer rests
    openTimer = setTimeout(async () => {
      const it = hit.it;
      if (it.kind === "ticker" && !it.picked && !xAsset.has(it.value)) {
        await waitForX(it.value, 3000); // X's answer, and a Solana version when X's coin is elsewhere
        if (pendingKey !== key) return; // the pointer moved on
      }
      applyX(it);
      if (it.offChain) { pendingKey = null; return; } // another chain: X's card stays
      pendingKey = null;
      openCard(key, hit, requestFor(it));
    }, Number(settings.hoverDelay) || 0);
  }

  document.addEventListener("keydown", (e) => e.key === "Escape" && close());
  window.addEventListener("scroll", () => openKey && close(), { passive: true });
  window.addEventListener("blur", close);

  // X's own cashtag card. X is left to open it (that is how X looks up the asset, and
  // how Mintsight learns X's answer), but it is hidden while the pointer is on a
  // cashtag Mintsight handles. For an asset on another chain it shows as usual.
  let unhideTimer = null;
  function hideXCard() { clear(unhideTimer); document.documentElement.dataset.mintsightXcard = "hide"; }
  function unhideXCard(delay = 0) {
    clear(unhideTimer);
    unhideTimer = setTimeout(() => { delete document.documentElement.dataset.mintsightXcard; }, delay);
  }
  document.addEventListener("pointerover", (e) => {
    const a = e.target instanceof Element && e.target.closest("a");
    if (!on("replaceXCard") || !isCashtagLink(a) || !/^\$[A-Za-z]/.test(a.textContent.trim())) {
      if (document.documentElement.dataset.mintsightXcard) unhideXCard(400);
      return;
    }
    const pick = pickedAsset(a);
    if (pick?.mint) return hideXCard(); // the author picked a Solana token: Mintsight's card, whatever X's hover says
    if (pick?.chain === "other") return unhideXCard();
    const sym = a.textContent.trim().slice(1).toUpperCase();
    const known = xAsset.get(sym);
    if (known && !known.solana && !known.bridge) unhideXCard();
    else hideXCard();
  }, true);

  // ---- data for the card -----------------------------------------------------

  const reports = new Map(); // request key -> Promise
  const requestFor = (it) => {
    if (!it.picked) return it.kind === "mint" ? { focus: it.value } : { symbol: it.value };
    const a = it.xPick ? xAsset.get(it.value) : null;
    if (a) bridgeName.set(it.picked, { name: a.name || "", by: a.by || "x", rank: a.rank || null });
    return { focus: it.picked, picked: it.bridged ? "bridged" : it.xPick ? (a?.by === "cg" ? "top" : "x") : "author", ticker: it.value };
  };
  const reqKey = (q) => q.focus || `$${q.symbol}`;

  function fetchReport(q) {
    const k = reqKey(q);
    if (!reports.has(k)) {
      const p = send({ type: "report", symbol: q.symbol, focus: q.focus });
      reports.set(k, p);
      p.then((r) => r.ok && learnTones(r.data, q));
      setTimeout(() => reports.delete(k), 60_000);
      p.then((r) => !r.ok && reports.delete(k));
    }
    return reports.get(k);
  }

  // "(MC: $7.5K)" after a ticker on X: the same market cap as the card's Overview.
  const capByMint = new Map();
  const capText = (n) => {
    if (!(n > 0) || !isFinite(n)) return null;
    const [v, u] = n >= 1e9 ? [n / 1e9, "B"] : n >= 1e6 ? [n / 1e6, "M"] : n >= 1e3 ? [n / 1e3, "K"] : [n, ""];
    return `(MC: $${v >= 100 || !u ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")}${u})`;
  };
  function learnTones(r, q) {
    for (const c of r.candidates || []) if (c.verdict) toneByMint.set(c.address, toneOf(c.verdict.tag));
    for (const c of r.candidates || []) { const mc = capText(c.marketCap ?? c.fdv); if (mc) capByMint.set(c.address, mc); }
    // A plain cashtag stands for the token Mintsight resolves it to (the most liquid).
    if (!q.focus && r.symbol) {
      const main = r.candidates.find((c) => c.address === r.selected);
      if (main?.verdict) toneByTicker.set(r.symbol, toneOf(main.verdict.tag));
      // The report's pick is the authority on which token the ticker means.
      if (main) {
        tickerMint.set(r.symbol, main.address);
        if (!mintInfo.get(main.address)?.image) mintInfo.set(main.address, { symbol: main.symbol, name: main.name, image: main.image });
      }
    }
    repaint();
    paintChips();
  }

  function loadImage(mint, url, img, fallback) {
    if (url && !mintInfo.get(mint)?.image) mintInfo.set(mint, { ...mintInfo.get(mint), image: url });
    logoFor(mint).then((src) => {
      if (src && img.isConnected) { img.src = src; img.hidden = false; fallback?.remove(); }
    });
  }

  // ---- DOM helpers -------------------------------------------------------------

  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style") Object.assign(el.style, v);
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false && c !== "") el.append(c instanceof Node ? c : String(c));
    return el;
  }
  const link = (href, text, cls) => /^https:\/\//.test(href || "") ? h("a", { href, target: "_blank", rel: "noopener noreferrer", class: cls }, text) : null;
  const solscan = (addr) => `https://solscan.io/account/${addr}`;
  // Chainabuse (TRM Labs) keeps scam reports people submit about addresses. Only a link: Mintsight
  // doesn't ask it anything and says nothing about what it holds.
  const chainabuse = (addr) => (IS_MINT.test(addr || "") ? `https://chainabuse.com/address/${addr}` : null);

  function themeName() {
    const parse = (el) => {
      const m = el && getComputedStyle(el).backgroundColor.match(/[\d.]+/g);
      return m && (m[3] === undefined || +m[3] > 0.5) ? m.slice(0, 3).map(Number) : null;
    };
    const rgb = parse(document.body) || parse(document.documentElement) || [0, 0, 0];
    const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
    return lum > 0.5 ? "light" : rgb[2] - rgb[0] > 15 ? "dim" : "dark";
  }
  function theme(card) {
    if (themeName() !== "light") card.classList.add("dark");
  }

  // ---- Mint drawing kit: icons, the seal, the mark, coins, launchpad logos ----------
  const SVG_NS = "http://www.w3.org/2000/svg";
  const svgEl = (tag, attrs = {}) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const ICONS = {
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    warn: '<path d="M12 8v5M12 17h.01"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
    chev: '<path d="m6 9 6 6 6-6"/>',
    arrow: '<path d="M7 17 17 7M8 7h9v9"/>',
  };
  function icon(name) {
    const s = svgEl("svg", { class: "i", viewBox: "0 0 24 24", "aria-hidden": "true" });
    s.innerHTML = ICONS[name] || "";
    return s;
  }

  // The verdict seal: a scalloped circle (a coin's milled edge) carrying the rank.
  const TONE_FILL = { green: "var(--green)", amber: "var(--amber)", blue: "var(--blue)", red: "var(--red)", neutral: "var(--dot)" };
  const TONE_TEXT = { green: "#04331F", amber: "#4A2E00", blue: "#FFFFFF", red: "#FFFFFF", neutral: "var(--ink2)" };
  function sealPath(R, n, amp, pts) {
    let d = "";
    for (let i = 0; i < pts; i++) {
      const a = (2 * Math.PI * i) / pts, r = R * (1 - amp) + R * amp * Math.cos(n * a);
      d += `${i ? "L" : "M"}${(R + r * Math.sin(a)).toFixed(2)} ${(R - r * Math.cos(a)).toFixed(2)}`;
    }
    return d + "Z";
  }
  function seal(text, size, tone, label) {
    const R = size / 2, big = size >= 30;
    const s = svgEl("svg", { class: "seal", width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: "img", "aria-label": label || text || "" });
    s.append(svgEl("path", { d: sealPath(R, big ? 12 : 9, big ? 0.075 : 0.1, big ? 96 : 54), style: `fill: ${TONE_FILL[tone] || TONE_FILL.neutral}` }));
    if (big) s.append(svgEl("circle", { cx: R, cy: R, r: (R * 0.8).toFixed(1), fill: "none", stroke: "#FFFFFF", "stroke-opacity": ".38", "stroke-width": Math.max(1, size / 34).toFixed(1) }));
    if (text) {
      const fs = size * (text.length === 1 ? 0.5 : text.length <= 2 ? 0.36 : 0.33);
      const t = svgEl("text", { x: R, y: (R + fs * 0.35).toFixed(1), "text-anchor": "middle", "font-weight": "800", "font-size": fs.toFixed(1), "letter-spacing": "-0.03em",
        style: `fill: ${TONE_TEXT[tone] || TONE_TEXT.neutral}; font-family: var(--f-disp)` });
      t.textContent = text;
      s.append(t);
    }
    return s;
  }

  // The mark: a mint leaf that is also an eye. It closes ("asleep") when something fails.
  const LEAF = "M10 32C19 14.5 45 13 54 32C45 51 19 49.5 10 32Z";
  let markSeq = 0;
  function markSvg(asleep) {
    const s = svgEl("svg", { class: "mark", viewBox: "0 0 64 64", role: "img", "aria-label": "Mintsight" });
    const g = svgEl("g", { transform: "rotate(-22 32 32) scale(1.12) translate(-3.4 -3.4)" });
    if (asleep) {
      g.append(svgEl("path", { d: LEAF, style: "fill: var(--well); stroke: var(--muted)", "stroke-opacity": ".55", "stroke-width": "1.8" }),
        svgEl("path", { d: "M15 32C24 40 40 40 49 32", fill: "none", style: "stroke: var(--muted)", "stroke-width": "2.6", "stroke-linecap": "round" }),
        svgEl("path", { d: "M24 37.6 22.4 41.4M32 38.6V42.8M40 37.6 41.6 41.4", style: "stroke: var(--muted)", "stroke-width": "2.2", "stroke-linecap": "round" }));
    } else {
      const id = `ms-leaf-${++markSeq}`;
      const defs = svgEl("defs");
      const lg = svgEl("linearGradient", { id, x1: "0.1", y1: "0", x2: "0.9", y2: "1" });
      lg.append(svgEl("stop", { offset: "0", "stop-color": "#A5FAD2" }), svgEl("stop", { offset: ".5", "stop-color": "#3EE6A0" }), svgEl("stop", { offset: "1", "stop-color": "#12B26F" }));
      defs.append(lg);
      s.append(defs);
      g.append(svgEl("path", { d: "M10.6 32 5.4 33.6", stroke: "#3EE6A0", "stroke-width": "3", "stroke-linecap": "round" }),
        svgEl("path", { d: LEAF, fill: `url(#${id})` }),
        svgEl("path", { d: "M12 32H52", stroke: "#0C8F58", "stroke-width": "1.4", opacity: ".55" }),
        svgEl("circle", { cx: "32", cy: "32", r: "10.4", fill: "#0B1510" }),
        svgEl("circle", { cx: "35.6", cy: "28.3", r: "3.3", fill: "#FFFFFF" }));
    }
    s.append(g);
    return s;
  }

  // A token's coin: its logo once loaded, else the greyed Mintsight eye.
  function coinEl(mint, symbol, image, size = 42) {
    const cls = `coin${size === 42 ? "" : ` s${size}`}`;
    const letter = h("span", { class: cls, "aria-hidden": "true" });
    if (mint) {
      const img = h("img", { class: cls, alt: "", hidden: true });
      loadImage(mint, image, img, letter);
      return h("span", { style: { display: "inline-flex", flex: "none" } }, letter, img);
    }
    return letter;
  }

  // The launchpad's own logo, only inside the card. Launch data first; else a vanity
  // address ending as a first guess; no match, no logo.
  const LP_FILES = {
    "pump-fun": ["pump.fun.svg", "pump.fun"], "letsbonk-fun": ["letsbonk.fun.svg", "Bonk.fun"], "bags-fm": ["bags.fun.svg", "Bags"],
    "boop-fun": ["boop.svg", "Boop"], moonshot: ["moonshot.svg", "Moonshot"], heaven: ["heaven.svg", "Heaven"], stonkfun: ["stonkfun.svg", "StonkFun"],
    "raydium-launchlab": ["Raydium.svg", "Raydium"], "meteora-dbc": ["met-dbc.svg", "Meteora"], believe: ["Believe.svg", "Believe"],
    "jup-studio": ["jup-studio.svg", "Jupiter Studio"], metadao: ["metadao.svg", "MetaDAO"],
  };
  // Logos drawn on a filled square get soft corners.
  const LP_SQUARE = new Set(["believe", "letsbonk-fun", "moonshot"]);
  const LP_ENDINGS = [[/pump$/, "pump-fun"], [/bonk$/, "letsbonk-fun"], [/BAGS$/, "bags-fm"], [/boop$/, "boop-fun"], [/jups$/, "jup-studio"], [/777$/, "heaven"], [/moon$/, "moonshot"]];
  function launchpadKey(t) {
    const lp = t?.launchpad;
    if (lp) {
      if (lp.id === "meteora-dbc" && /believe/i.test(lp.name || "")) return "believe";
      if (LP_FILES[lp.id]) return lp.id;
      if (lp.id !== "launchpad") return null; // launch data names another launchpad: no guess
    }
    for (const [re, key] of LP_ENDINGS) if (re.test(t?.address || "")) return key;
    return null;
  }
  // The token's own links, when CoinGecko has them: its website, X account and Telegram.
  const SOCIAL_ICONS = {
    web: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3Z" fill="none" stroke="currentColor" stroke-width="2"/>',
    x: '<path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>',
    tg: '<path d="M21.9 4.3 18.7 19.5c-.2 1-.9 1.3-1.7.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.3-5 9.1-8.2c.4-.4-.1-.6-.6-.2L6.3 13.2l-4.8-1.5c-1-.3-1.1-1 .2-1.5L20.5 3c.9-.3 1.6.2 1.4 1.3Z"/>',
  };
  function socialLinks(c) {
    const link = (kind, href, label) => {
      const svg = svgEl("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
      svg.innerHTML = SOCIAL_ICONS[kind];
      return h("a", { class: "xacct", href, target: "_blank", rel: "noopener noreferrer", title: label, "aria-label": label }, svg);
    };
    const out = [];
    const site = (c.websites || []).map((u) => { try { return new URL(u); } catch { return null; } }).find((u) => u && (u.protocol === "https:" || u.protocol === "http:"));
    if (site) out.push(link("web", site.href, site.hostname.replace(/^www\./, "")));
    const x = String(c.twitter || "").trim().replace(/^@/, "");
    if (/^[A-Za-z0-9_]{1,15}$/.test(x)) out.push(link("x", `https://x.com/${x}`, `@${x} on X`));
    const tg = String(c.telegram || "").trim().replace(/^@/, "").replace(/^(https?:\/\/)?(t\.me|telegram\.me)\//i, "");
    if (/^[A-Za-z0-9_]{4,32}$/.test(tg)) out.push(link("tg", `https://t.me/${tg}`, `${tg} on Telegram`));
    return out.length ? h("span", { class: "socials" }, out) : null;
  }

  function lpLogo(t) {
    const key = launchpadKey(t);
    if (!key || !chrome.runtime?.getURL) return null;
    const [file, name] = LP_FILES[key];
    const look = LP_SQUARE.has(key) ? " sq" : "";
    return h("span", { class: `lp${look}${key === "heaven" ? " heaven" : ""}`, role: "img", "aria-label": `Launched on ${name}`, title: `Launched on ${name}` },
      h("img", { alt: "", src: chrome.runtime.getURL(`icons/launchpads/${file}`) }));
  }

  function place(card) {
    const m = 8, gap = 6, r = anchorRect;
    card.style.maxWidth = `${innerWidth - 2 * m}px`;
    card.style.left = `${Math.max(m, Math.min(r.left - 16, innerWidth - card.offsetWidth - m))}px`;
    card.style.maxHeight = "";
    const below = innerHeight - m - (r.bottom + gap), above = r.top - gap - m, hgt = card.offsetHeight;
    const useBelow = hgt <= below || (hgt > above && below >= above);
    const room = Math.max(160, useBelow ? below : above);
    if (hgt > room) card.style.maxHeight = `${room}px`;
    card.style.top = `${useBelow ? r.bottom + gap : r.top - gap - Math.min(hgt, room)}px`;
  }

  // ---- card ------------------------------------------------------------------
  // Mint: a hero (who it is and the verdict seal, on a wash of the verdict's colour), a
  // pill tab switcher, and a panel that is always 196px tall, so the card stays about
  // 461px and never runs off the screen.

  const VERDICT_WORDS = { only: "Only one", original: "Original", first: "First", main: "Most liquid", copycat: "Copy", similar: "Similar" };
  const VERDICT_TONE = { only: "green", original: "green", first: "green", main: "blue", copycat: "amber", similar: "neutral" };
  const toneOfTag = (tag) => VERDICT_TONE[tag] || "neutral";
  const rankText = (c) => (c.verdict?.tag === "only" ? "1/1" : c.launchRank === 1 ? "1st" : c.launchRank ? `#${c.launchRank}` : "?");
  const symOf = (c, r) => (c?.symbol || r?.symbol || "").replace(/^\$/, "");
  const closeBtn = (onclick = close, label = "Close") => h("button", { class: "x", type: "button", title: label, "aria-label": label, onclick }, icon("close"));
  const monthYear = (ts) => (ts ? new Date(ts).toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "");

  async function openCard(key, hit, req) {
    const id = ++requestId;
    openKey = key;
    anchorRect = hit.rect;
    cardAnchor = hit.el || hit.it.node?.parentElement || null;
    mount();
    const card = h("div", { class: "card", role: "dialog", "aria-label": "Token details" });
    theme(card);
    card.append(skeleton());
    layer.replaceChildren(card);
    place(card);
    // A report can wait its turn under CoinGecko's rate limit: say so.
    const slow = setTimeout(() => {
      if (id !== requestId || !card.querySelector(".sk")) return;
      card.querySelector(".skc")?.append(h("p", { class: "slow" }, "Still looking. This can take up to a minute."));
      place(card);
    }, 4000);

    const res = await fetchReport(req);
    clearTimeout(slow);
    if (id !== requestId) return;
    if (!res.ok) return message(card, hit.it, res);
    const r = res.data;
    if (r.notToken) return message(card, hit.it, { code: "not_token", error: "This address isn't a Solana token. It may be a wallet or program address." });
    if (!r.candidates.length) return message(card, hit.it, { code: "no_dex", error: `No Solana token with the ticker $${r.symbol} is trading on a DEX yet.` });
    render(card, r, r.selected, req.picked, id);
  }

  const label = (it) => (it.kind === "mint" && !it.picked ? F.short(it.value) : `$${it.value}`);

  function skeleton() {
    const sk = (w, hgt, r = 7, mt = 0) => h("div", { class: "sk", style: { width: w, height: `${hgt}px`, borderRadius: `${r}px`, marginTop: `${mt}px` } });
    return h("div", { class: "skc", "aria-busy": "true", "aria-label": "Loading" },
      h("div", { class: "skrow" }, sk("42px", 42, 21), h("div", { style: { flex: "1" } }, sk("55%", 14), sk("30%", 10, 5, 7))),
      h("div", { class: "skrow", style: { marginTop: "16px", gap: "12px" } }, sk("52px", 52, 26), h("div", { style: { flex: "1" } }, sk("40%", 16), sk("90%", 10, 5, 8))),
      sk("100%", 36, 18, 18), sk("100%", 14, 7, 16), sk("70%", 14, 7, 10));
  }

  // Messages: a title and one line. The mark closes its eye when something failed.
  const MESSAGES = {
    no_key: ["Add your API key", false, "Open settings"],
    bad_key: ["Your API key didn't work", true, "Open settings"],
    rate_limited: ["Busy right now", true],
    timeout: ["Can't connect", true],
    network: ["Can't connect", true],
    http: ["Can't reach CoinGecko", true],
    stale: ["Mintsight was updated", false, "Refresh"],
    not_token: ["Not a token", false],
    no_dex: ["Not trading yet", false],
  };
  function message(card, it, res) {
    const code = res.code === "stale" || res.error === STALE ? "stale" : res.code;
    const [title, asleep, act] = MESSAGES[code] || ["Something went wrong", true];
    const action = act ? h("button", { class: "mact", type: "button", onclick: () => (act === "Refresh" ? location.reload() : send({ type: "openSettings" })) }, act) : null;
    delete card.dataset.tone;
    card.replaceChildren(h("div", { class: "msgc", role: "status" },
      h("div", { class: "mtop" }, h("span", { class: it.kind === "mint" && !it.picked ? "mono" : null }, label(it)), closeBtn()),
      h("div", { class: "mbody" }, markSvg(asleep),
        h("div", { style: { flex: "1" } }, h("div", { class: "mt" }, title), h("p", { class: "mx" }, res.error || "Something went wrong."), action))));
    place(card);
  }

  // "Powered by CoinGecko API" (CoinGecko's attribution guide) wherever its data shows (the hackathon's rule), and RugCheck's
  // credit when its risk data is on screen.
  function credit(c) {
    return h("span", {}, "Powered by ", link("https://www.coingecko.com/en/api", "CoinGecko API"),
      c?.rug?.url ? [" · Risks by ", link(c.rug.url, "RugCheck")] : null);
  }
  // "Also on Jupiter · GMGN ↗": the other places to trade it.
  function alsoOn(c, skipFirst) {
    const list = self.MS_tradeLinks(settings, { mint: c.address, launchpad: c.launchpad?.id }).slice(skipFirst ? 1 : 0, skipFirst ? 4 : 3);
    if (!list.length) return [];
    return ["Also on ", ...list.flatMap((p, i) => [i ? " · " : "", link(p.url, p.name)]), icon("arrow")];
  }

  // The toolbar menu lists the last tokens whose cards were opened.
  const RECENT_MAX = 12;
  function remember(c, r) {
    const entry = {
      address: c.address, symbol: c.symbol || r.symbol || "", name: c.name || "",
      image: typeof c.image === "string" && c.image.startsWith("https://") ? c.image : null,
      verdict: c.verdict?.tag || null, rank: c.launchRank || null, count: r.candidates.length, launchpad: c.launchpad?.id || null, at: Date.now(),
    };
    chrome.storage.local.get({ recent: [] }).then(({ recent }) => {
      const list = [entry, ...(Array.isArray(recent) ? recent : []).filter((x) => x.address !== entry.address)].slice(0, RECENT_MAX);
      return chrome.storage.local.set({ recent: list });
    }).catch(() => {});
  }

  function render(card, r, address, picked, id) {
    const c = r.candidates.find((x) => x.address === address) || r.candidates[0];
    if (!card.dataset.remembered) { card.dataset.remembered = "1"; remember(c, r); }
    card.dataset.tone = toneOfTag(c.verdict?.tag);
    const tagged = picked && c.address === r.selected ? picked : null;

    const ov = overviewPanel(c, r);
    const copies = r.candidates.length > 1 ? copiesPanel(card, r, c, picked, id) : null;
    const safety = safetyPanel(c);
    // Buying in the card can be turned off by Mintsight's admin (referrals.js MS_FLAGS);
    // the Trade tab then only links to other sites.
    const tradeOn = () => self.MS_FLAGS?.features?.trade !== false;
    const buy = on("walletBuy") && tradeOn() ? buySection(c) : null;
    const footLeft = h("span", {}, credit(c));
    const footRight = h("span", { class: "also" });
    const tabs = tabbed([
      { id: "overview", label: "Overview", panel: ov.el },
      copies && { id: "copies", label: "Copies", count: r.candidates.length, panel: copies.el },
      { id: "safety", label: "Safety", panel: safety.el },
      // In a post, Trade opens the trade panel under the post's text; elsewhere (a bio,
      // a name) it trades inside the card.
      { id: "trade", label: "Trade", panel: buy ? buy.el : tradeOnly(c), onShow: () => {
        const post = on("walletBuy") && tradeOn() ? postTextOf(cardAnchor) : null;
        if (post && openTerminal(c, post)) close();
        else buy?.show();
      } },
    ], (d) => footRight.replaceChildren(...(d.id === "trade" ? alsoOn(c, !buy) : [])));

    card.replaceChildren(heroEl(c, r, tagged), tabs.bar, tabs.panels, h("div", { class: "foot" }, footLeft, footRight));
    place(card);

    // Safety and "who launched it" fill in as Solana and RugCheck answer.
    const refresh = () => {
      if (id !== requestId || !card.isConnected) return;
      safety.update(); ov.update(); buy?.update();
      footLeft.replaceChildren(credit(c));
    };
    // The onchain mint check comes straight from Solana, independently of CoinGecko.
    send({ type: "mintCheck", mint: c.address }).then((res) => {
      if (id !== requestId || !card.isConnected) return;
      if (!res.ok || !res.data.isMint) {
        safety.note(res.ok ? "Solana says this address isn't a token mint." : `Onchain check unavailable: ${res.error}`);
        return;
      }
      c.onchain = res.data;
      safety.note(`Mint and freeze authority read from Solana just now (${res.data.program}).`);
      refresh();
    });
    // RugCheck: the creator wallet when CoinGecko has none, the creator's track record,
    // liquidity locks, insiders and RugCheck's own findings.
    if (!c.rug) {
      send({ type: "rugcheck", mint: c.address }).then((res) => {
        if (res.ok && res.data) { c.rug = res.data; refresh(); }
      });
    }
    // Wallets that bought in the launch block (bundles.js): one line in Safety.
    if (!c.bundle && c.launchedAt) {
      send({ type: "bundle", mint: c.address, launchedAt: c.launchedAt }).then((res) => {
        if (res.ok && (res.data?.status === "ok" || res.data?.tool)) { c.bundle = res.data; refresh(); }
      });
    }
    // When the token's website was registered (RDAP through Mintsight's proxy), once per domain.
    if (!c.site) {
      send({ type: "siteAge", websites: c.websites || [] }).then((res) => {
        if (res.ok && res.data?.line) { c.site = res.data; refresh(); }
      });
    }
    ov.loadSpark(() => id === requestId && card.isConnected);
  }

  // ---- hero -------------------------------------------------------------------------

  function heroEl(c, r, picked) {
    const tag = c.verdict?.tag;
    const change = c.priceChange?.h24 != null ? Number(c.priceChange.h24) : null;
    const sym = symOf(c, r);
    const note = noteFor(c, r, picked);
    const idRow = h("div", { class: "id" },
      coinEl(c.address, sym, c.image),
      h("div", { class: "who" },
        h("div", { class: "name", title: c.name || sym }, c.name || `$${sym}`),
        h("div", { class: "sub" }, h("span", { class: "sym" }, `$${sym}`), lpLogo(c), socialLinks(c), note)),
      h("div", { class: "quote" },
        h("div", { class: "price" }, F.price(c.priceUsd)),
        h("div", { class: `chg ${change > 0 ? "up" : change < 0 ? "down" : "flat"}` }, change == null ? "—" : `${change >= 0 ? "▲" : "▼"} ${Math.abs(change).toFixed(1)}%`)),
      closeBtn());
    const word = VERDICT_WORDS[tag] || "Unclear";
    const verdict = h("div", { class: "verdict", role: "status" },
      seal(rankText(c), 52, toneOfTag(tag), word),
      h("div", { class: "vtext" }, h("div", { class: "vword" }, word), h("div", { class: "vline" }, c.verdict?.text || "")));
    return h("div", { class: "hero" }, idRow, verdict, launchLine(c, r));
  }

  // "· Trending #4", or the author's pick in blue (its full sentence on hover).
  function noteFor(c, r, picked) {
    if (picked) {
      const text = picked === "author" ? "Author's pick" : picked === "bridged" ? "On Solana" : picked === "top" ? "CoinGecko's pick" : "X's pick";
      return h("span", { class: "note pick", title: pickedNote(c, r, picked) }, `· ${text}`);
    }
    const t = (c.tags || []).find((x) => ["trending", "gainer", "loser", "new"].includes(x.type)) || (c.tags || [])[0];
    return t ? h("span", { class: "note" }, `· ${tagLabel(t)}`) : null;
  }

  function pickedNote(c, r, picked) {
    const sym = `$${symOf(c, r)}`;
    const from = bridgeName.get(c.address);
    if (picked === "bridged") {
      const coin = from?.name || c.name || sym;
      return from?.by === "cg"
        ? `${sym} is ${coin}, a top coin on its own chain. This is ${coin} on Solana, the version CoinGecko links to it. Other ${sym} tokens are left out.`
        : `On X, ${sym} is ${coin} on its own chain. This is ${coin} on Solana, a version verified by Jupiter.`;
    }
    if (picked === "top") {
      const rank = from?.rank ? `, #${from.rank} on CoinGecko,` : "";
      return `${sym} is ${from?.name || c.name || sym}${rank} and this is its token on Solana. Other ${sym} tokens are left out.`;
    }
    const first = r.candidates.find((o) => o.launchRank === 1);
    const copy = c.verdict?.tag === "copycat" && first && first.address !== c.address
      ? ` It's a copy: the first ${sym} on Solana is ${first.name || F.short(first.address)}.` : "";
    return (picked === "x" ? `On X, ${sym} points to this exact token.` : "The author of this post tagged this exact token.") + copy;
  }

  // Dots in launch order: the first is a small mint seal, this token a ring in the
  // verdict's colour. Long lineups are squeezed to 12 dots.
  function launchLine(c, r) {
    const n = r.candidates.length;
    if (n < 2 || c.verdict?.tag === "only" || !c.launchRank) return null;
    const dots = Math.min(n, 12);
    const at = Math.min(dots - 1, Math.round(((c.launchRank - 1) / Math.max(1, n - 1)) * (dots - 1)));
    const pos = (i) => `calc(8px + (100% - 16px) * ${(i / (dots - 1)).toFixed(4)})`;
    const track = h("div", { class: "track" }, h("span", { class: "rail" }));
    for (let i = 0; i < dots; i++) {
      const el = i === 0
        ? h("span", { class: `lf${at === 0 ? " cur" : ""}` }, seal("", at === 0 ? 16 : 12, "green", at === 0 ? "This token, the first" : "The first"))
        : h("span", { class: i === at ? "lc" : "ld" });
      el.style.left = pos(i);
      track.append(el);
    }
    const first = r.candidates.find((o) => o.launchRank === 1);
    const left = c.launchRank === 1 ? "This one was first" : first ? ["First: ", h("b", {}, first.name || F.short(first.address))] : "Launch order from CoinGecko";
    const what = r.candidates.some((o) => o.match && o.match !== "same") ? "with this ticker or name" : "with this ticker";
    return h("div", { class: "lline", "aria-label": `Launched ${c.launchRank} of ${n} ${what}` },
      track, h("div", { class: "labels" }, h("span", {}, left), h("span", {}, `${n} ${what}`)));
  }

  // ---- tabs ---------------------------------------------------------------------

  // A pill switcher and its panels. Overview (the first) is selected each time a card renders.
  let tabSeq = 0;
  function tabbed(defs, onSelect) {
    const list = defs.filter(Boolean);
    const uid = `ms-${++tabSeq}`;
    const buttons = [], panels = [];
    const select = (i, focus) => {
      buttons.forEach((b, j) => {
        const sel = i === j;
        b.setAttribute("aria-selected", String(sel));
        b.tabIndex = sel ? 0 : -1;
        panels[j].hidden = !sel;
      });
      onSelect?.(list[i]);
      list[i].onShow?.();
      if (focus) buttons[i].focus();
    };
    list.forEach((d, i) => {
      buttons.push(h("button", { class: "tab", role: "tab", id: `${uid}-t-${d.id}`, "aria-controls": `${uid}-p-${d.id}`, type: "button", onclick: () => select(i) },
        d.label, d.count != null ? h("span", { class: "count num" }, d.count) : null));
      panels.push(h("div", { class: "panel", role: "tabpanel", id: `${uid}-p-${d.id}`, "aria-labelledby": `${uid}-t-${d.id}` }, d.panel));
    });
    const bar = h("div", { class: "tabs", role: "tablist", "aria-label": "Token details" }, buttons);
    bar.addEventListener("keydown", (e) => {
      const i = buttons.indexOf(e.target);
      if (i < 0) return;
      const n = buttons.length;
      const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
      if (to == null) return;
      e.preventDefault();
      select(to, true);
    });
    const wrap = h("div", {}, panels);
    select(0);
    return { bar, panels: wrap };
  }

  // A panel can open up to show everything (it then scrolls inside its 196px).
  function moreButton(panelEl, count, noun, onToggle) {
    const btn = h("button", { class: "more", type: "button" });
    const set = (all) => {
      panelEl.closest(".panel")?.classList.toggle("all", all);
      btn.classList.toggle("up", all);
      btn.replaceChildren(all ? "Show fewer" : `${noun === "checks" ? "See all checks" : `Show all ${count}`}`, icon("chev"));
      btn.setAttribute("aria-expanded", String(all));
      onToggle(all);
    };
    btn.addEventListener("click", () => set(btn.getAttribute("aria-expanded") !== "true"));
    return { btn, reset: () => set(false) };
  }

  // ---- tags ---------------------------------------------------------------------

  function tagLabel(t) {
    const pct = (n) => `${Math.abs(n) >= 100 ? Math.round(Math.abs(n)).toLocaleString("en-US") : Math.abs(n).toFixed(0)}%`;
    switch (t.type) {
      case "trending": return `Trending #${t.rank}`;
      case "gainer": return `Top gainer +${pct(t.pct)}`;
      case "loser": return `Top loser −${pct(t.pct)}`;
      case "new": return `New · ${F.age(t.since)}`;
      case "major": return `Major #${t.rank}`;
      case "stablecoin": return "Stablecoin";
      case "stock": return "Tokenized stock";
      case "commodity": return "Commodity";
      case "etf": return "ETF";
    }
    return t.type;
  }

  // ---- overview -------------------------------------------------------------------

  function overviewPanel(c, r) {
    const stat = (k, v, warn) => h("div", { class: "stat" }, h("b", { class: warn ? "warn" : null }, v), h("span", {}, k));
    const sparkBox = h("div", { class: "spark", "aria-hidden": "true" }, h("span", { class: "lab" }, "24h"), h("div", { class: "sk" }));
    const lines = h("div", { class: "lines" });
    const fill = () => lines.replaceChildren(launchSentence(c), creatorSentence(c, r));
    fill();
    const el = h("div", { style: { display: "flex", flexDirection: "column", height: "100%" } },
      h("div", { class: "stats" },
        stat("Mkt cap", F.usd(c.marketCap ?? c.fdv)),
        stat("Liquidity", F.usd(c.liquidity), (c.liquidity ?? 0) < 10_000),
        stat("Vol 24h", F.usd(c.volume24h)),
        stat("Age", F.age(c.launchedAt))),
      sparkBox, lines, summaryTools(c, r));
    async function loadSpark(alive) {
      const pool = c.mainPool?.address;
      if (!pool) { sparkBox.hidden = true; return; }
      const res = await send({ type: "chart", pool, token: c.address, range: "1D" });
      if (!alive()) return;
      if (!res.ok || res.data.length < 2) { sparkBox.hidden = true; return; }
      const pts = res.data, W = 286, H = 30;
      const ps = pts.map((p) => p[1]), lo = Math.min(...ps), hi = Math.max(...ps), t0 = pts[0][0], t1 = pts[pts.length - 1][0];
      const xy = pts.map(([t, p]) => [((t - t0) / (t1 - t0 || 1)) * (W - 4), H - 3 - ((p - lo) / (hi - lo || 1)) * (H - 7)]);
      const d = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
      const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none" });
      const [ex, ey] = xy[xy.length - 1];
      svg.append(svgEl("path", { class: "sa", d: `${d}L${xy[xy.length - 1][0]} ${H}L0 ${H}Z` }), svgEl("path", { class: "sl", d, "vector-effect": "non-scaling-stroke" }),
        svgEl("circle", { class: "se", cx: ex.toFixed(1), cy: ey.toFixed(1), r: "3.2", "vector-effect": "non-scaling-stroke" }));
      sparkBox.classList.toggle("down", ps[ps.length - 1] < ps[0]);
      sparkBox.replaceChildren(h("span", { class: "lab" }, "24h"), svg);
    }
    return { el, update: fill, loadSpark };
  }

  function launchSentence(c) {
    const g = c.graduation;
    const where = c.launchpad ? `on ${c.launchpad.name}` : c.firstDex ? `on ${c.firstDex}` : "";
    if (g && !g.completed && g.percent != null) {
      const text = `Still on ${c.launchpad?.name || "its launchpad"}'s launch curve`;
      return h("div", { class: "ln", title: `${text}: ${g.percent.toFixed(0)}% of the way to graduating.` },
        text, h("span", { class: "bar" }, h("i", { style: { width: `${Math.min(100, g.percent)}%` } })), `${g.percent.toFixed(0)}%`);
    }
    let text = c.launchedAt ? `Launched ${where} ${F.age(c.launchedAt)} ago, ${F.date(c.launchedAt)}.` : "Launch date unknown.";
    if (g?.completed) text = `Launched ${where}${g.movedTo ? `, now trading on ${g.movedTo}` : ", graduated"}${g.tookMs != null ? ` after ${F.duration(g.tookMs)}` : ""}.`;
    return h("div", { class: "ln", title: text }, text.replace(/\s+/g, " "));
  }

  // One line on who launched it: the worst news first.
  function creatorSentence(c, r) {
    const rug = c.rug;
    const wallet = c.developer || rug?.creator;
    const who = (text) => (wallet ? [link(solscan(wallet), "Its creator"), text] : ["Its creator", text]);
    const line = (cls, kids, title) => h("div", { class: `ln${cls ? ` ${cls}` : ""}`, title: title || kids.map((k) => (typeof k === "string" ? k : k?.textContent || "")).join("") }, kids);
    if (rug?.risks.some((x) => /creator.*rug/i.test(x.name))) return line("bad", who(" has rugged tokens before, says RugCheck."));
    if (c.sameDeployerCount) return line("warn", who(` launched ${c.sameDeployerCount} other $${symOf(c, r)} token${c.sameDeployerCount > 1 ? "s" : ""}.`));
    if (c.cgSymbol) return line("soft", [`Its onchain ticker is ${c.symbol}; CoinGecko still lists it as ${c.cgSymbol}.`]);
    const held = c.developer ? c.developerHoldingPct : rug?.creatorBalancePct;
    if (wallet && held != null) return line("", who(` holds ${held.toFixed(held < 10 ? 1 : 0)}% of the supply.`), `${wallet} created it and holds ${held.toFixed(2)}% of the supply now.`);
    if (rug?.creatorTokenCount && (!c.developer || rug.creator === c.developer)) {
      return line(rug.creatorTokenCount >= 3 ? "warn" : "", who(` has launched ${rug.creatorTokenCount} other token${rug.creatorTokenCount > 1 ? "s" : ""}.`));
    }
    if (wallet) return line("", who(" is known; it holds none of the supply now."), wallet);
    return line("soft", [!c.infoLoaded || !rug ? "Checking who launched it…" : "Neither CoinGecko nor RugCheck lists the wallet that created this token."]);
  }

  // A plain-English note people can paste into a reply.
  function summaryText(c, r) {
    const s = [];
    s.push(`$${r.symbol} on Solana: ${c.name} (${c.address}).`);
    s.push(c.verdict.text);
    if (c.launchpad || c.launchedAt) s.push(`Launched${c.launchpad ? ` on ${c.launchpad.name}` : ""}${c.launchedAt ? ` ${F.date(c.launchedAt)}` : ""}.`);
    if (c.graduation?.completed && c.graduation.tookMs != null) s.push(`Graduated after ${F.duration(c.graduation.tookMs)}.`);
    s.push(`Liquidity ${F.usd(c.liquidity)}, market cap ${F.usd(c.marketCap ?? c.fdv)}.`);
    if (c.developer) s.push(`Deployer ${F.short(c.developer)}${c.developerHoldingPct != null ? ` holds ${c.developerHoldingPct.toFixed(1)}%` : ""}.`);
    if (c.top10Pct != null) s.push(`Top 10 holders: ${c.top10Pct.toFixed(0)}%.`);
    if (c.rug?.topHolder?.pct >= 10) s.push(`Biggest holder: ${c.rug.topHolder.pct.toFixed(0)}%.`);
    if (c.rug?.rugged) s.push("RugCheck marks it as rugged.");
    if (c.rug?.lpLockedPct != null) s.push(`Liquidity locked: ${c.rug.lpLockedPct.toFixed(0)}%.`);
    s.push(c.rug ? "Powered by CoinGecko API, risk data by RugCheck, via mintsight.fun" : "Powered by CoinGecko API, via mintsight.fun");
    return s.join(" ");
  }

  function copyButton(text, value, title) {
    const lab = h("span", {}, text);
    const btn = h("button", { class: "ghost", type: "button", title: title || text, "aria-label": title || text }, icon("copy"), lab);
    btn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(value()); lab.textContent = "Copied"; } catch { lab.textContent = "Couldn't copy"; }
      setTimeout(() => (lab.textContent = text), 1200);
    });
    return btn;
  }
  // The token's CoinGecko page when CoinGecko lists the coin; otherwise its page on
  // GeckoTerminal, CoinGecko's onchain site, which has every token with a pool.
  function viewLink(c) {
    // "View on GeckoTerminal" doesn't fit beside the copy buttons; the arrow says it.
    const [href, where, label] = c.coingeckoId
      ? [`https://www.coingecko.com/en/coins/${encodeURIComponent(c.coingeckoId)}`, "CoinGecko", "View on CoinGecko"]
      : [`https://www.geckoterminal.com/solana/tokens/${encodeURIComponent(c.address)}`, "GeckoTerminal", "GeckoTerminal"];
    return h("a", { class: "ghost", href, target: "_blank", rel: "noopener noreferrer", title: `View ${c.symbol ? "$" + c.symbol : "this token"} on ${where}` }, icon("arrow"), h("span", {}, label));
  }
  function summaryTools(c, r) {
    return h("div", { class: "tools" }, copyButton("Address", () => c.address, "Copy address"), copyButton("Summary", () => summaryText(c, r), "Copy summary"), viewLink(c));
  }

  // ---- copies ---------------------------------------------------------------------

  function copiesPanel(card, r, current, picked, id) {
    const order = [...r.candidates].sort((a, b) => (a.launchRank || 1e9) - (b.launchRank || 1e9));
    const list = h("ul", { class: "rows" });
    const row = (o) => {
      const on = o.address === current.address;
      const tag = o.verdict?.tag;
      const rank = o.launchRank === 1 ? seal("1", 20, "green", "First") : h("span", {}, o.launchRank ? `#${o.launchRank}` : "?");
      // A near miss shows its own ticker, so $STRK next to $STARK is plain to see.
      const own = symOf(o, r).toUpperCase() !== symOf(null, r).toUpperCase() ? `$${symOf(o, r)}` : "";
      const when = on ? "this one" : o.sameDeployerCount ? "Same creator" : monthYear(o.launchedAt);
      const meta = [own, when].filter(Boolean).join(" · ");
      const kind = tag === "copycat" ? "Copy" : tag === "similar" ? "Similar, not a copy" : VERDICT_WORDS[tag] || "";
      return h("li", {}, h("button", { class: `crow${on ? " on" : ""}`, type: "button", title: `${o.name || o.symbol} · ${kind ? `${kind} · ` : ""}${o.address}`, onclick: () => switchTo(card, r, o, picked, id) },
        h("span", { class: `crank${tag === "copycat" ? " copy" : tag === "similar" ? " sim" : ""}` }, rank),
        h("span", { class: "cname" }, h("b", {}, o.name || o.symbol), meta ? h("span", { class: `cmeta${!on && o.sameDeployerCount ? " warn" : ""}` }, ` · ${meta}`) : null),
        lpLogo(o),
        h("span", { class: "cliq" }, F.usd(o.liquidity))));
    };
    // Four rows; the current token is always one of them.
    const few = () => {
      const i = order.findIndex((o) => o.address === current.address);
      return i < 4 ? order.slice(0, 4) : [...order.slice(0, 3), order[i]];
    };
    const show = (all) => list.replaceChildren(...(all ? order : few()).map(row));
    const el = h("div", { style: { display: "flex", flexDirection: "column", height: "100%" } },
      h("div", { class: "colhead" }, h("span", {}, "Oldest first"), h("span", {}, "Liquidity")), list);
    const more = order.length > 4 ? moreButton(el, order.length, "copies", show) : null;
    el.append(h("div", { class: "pfoot", title: "Order comes from each token's earliest pool on CoinGecko. Liquidity is the money in all its pools; on a launchpad's bonding curve, only what buyers have paid in, read onchain." },
      more ? more.btn : h("span", {}), h("span", {}, "Launch order from CoinGecko")));
    if (more) more.reset(); else show(true);
    return { el };
  }

  async function switchTo(card, r, o, picked, id) {
    if (o.infoLoaded || r.detailedAll) return render(card, r, o.address, picked, id);
    const res = await fetchReport({ focus: o.address }); // Demo plan: load this token's details now
    if (id !== requestId) return;
    if (res.ok) render(card, res.data, o.address, false, id);
  }

  // ---- safety ---------------------------------------------------------------------

  function safetyChecks(c) {
    const onchain = c.onchain, rug = c.rug;
    const out = [];
    const add = (level, text) => out.push({ level, text });
    if (rug?.rugged) add("bad", "RugCheck marks this token as rugged: its liquidity was pulled.");
    const mintAuth = onchain ? onchain.mintAuthority : c.mintAuthority === "no" ? null : c.mintAuthority;
    const freezeAuth = onchain ? onchain.freezeAuthority : c.freezeAuthority === "no" ? null : c.freezeAuthority;
    const issued = c.tags?.find((t) => ["stablecoin", "stock", "etf", "commodity"].includes(t.type));
    const what = issued && tagLabel(issued).toLowerCase().replace(/^etf$/, "an ETF token").replace(/^(stablecoin|tokenized stock|commodity)$/, "a $1");
    if (onchain || c.mintAuthority != null) {
      if (!mintAuth) add("ok", "No one can mint more tokens.");
      else if (issued) add("warn", `The issuer can mint more tokens, as expected for ${what}.`);
      else add("bad", "Someone can still mint more tokens.");
    }
    if (onchain || c.freezeAuthority != null) {
      if (!freezeAuth) add("ok", "No one can freeze holders' tokens.");
      else if (issued) add("warn", `The issuer can freeze holders' tokens, as expected for ${what}.`);
      else add("bad", "Someone can freeze holders' tokens.");
    }
    for (const w of onchain?.warnings || []) add("bad", w);
    if (c.honeypot === true || c.honeypot === "yes") add("bad", "Flagged as a honeypot: you may not be able to sell.");
    if (c.top10Pct > 50) add("warn", `The top 10 holders own ${c.top10Pct.toFixed(0)}% of the supply.`);
    // A bundled launch: the creator plus other wallets buying in the launch block.
    // The launch tool (launchtools.js) is named only on its own mark. A deployer (J7,
    // uxento) counts only alongside a bundle; a tool made to bundle counts on its own.
    const b = c.bundle;
    const tool = b?.tool;
    const made = tool ? ` Launched with ${tool.name}${tool.bundler ? ", a bundling tool" : ""}.` : "";
    if (b?.wallets?.length >= 2 && b.pct >= 5) {
      const mine = new Set(b.wallets.map((w) => w.address));
      const still = rug?.holders ? rug.holders.filter((x) => mine.has(x.owner)).reduce((s, x) => s + x.pct, 0) : null;
      const now = still == null ? "" : still >= 0.5 ? ` They still hold ${still.toFixed(0)}%.` : " None of them is a top-20 holder now.";
      add(tool?.bundler || (b.pct >= 20 && (still == null || still >= 5)) ? "bad" : "warn", `Likely bundled: ${b.wallets.length} wallets bought ${b.pct.toFixed(0)}% in the first block.${now}${made}`);
    } else if (tool?.bundler) {
      add("bad", `Launched with ${tool.name}, a tool made to spread a launch across many wallets.`);
    }
    if (c.developerHoldingPct > 10) add("warn", `The deployer still holds ${c.developerHoldingPct.toFixed(0)}% of the supply.`);
    if (rug) {
      // Locks matter for new launches; long-lived tokens sit in open LP pools by design.
      const young = !c.launchedAt || Date.now() - c.launchedAt < 30 * 86_400_000;
      if (rug.lpLockedPct != null && (young || rug.lpLockedPct >= 95)) {
        if (rug.lpLockedPct >= 95) add("ok", `${rug.lpLockedPct.toFixed(0)}% of its liquidity is locked or burned.`);
        else add(rug.lpLockedPct < 50 ? "bad" : "warn", `Only ${rug.lpLockedPct.toFixed(0)}% of its liquidity is locked; the rest can be pulled.`);
      }
      // One wallet with a big share can crash the price by selling. Old tokens' biggest
      // holders are often exchanges, so for them only a very large share is flagged.
      const big = rug.topHolder;
      if (big && (big.pct >= 30 || (young && big.pct >= 10))) {
        const who = young ? "One wallet" : "One wallet (maybe an exchange or the team)";
        add(big.pct >= 30 ? "bad" : "warn", `${who} holds ${big.pct.toFixed(0)}% of the supply. If it sells, the price can fall hard.`);
      }
      if (rug.insiderHolders) add("warn", `${rug.insiderHolders} of the top 20 holders are flagged by RugCheck as insiders.`);
      else if (young && rug.insiders) add("warn", `RugCheck links ${rug.insiders} holder wallet${rug.insiders > 1 ? "s" : ""} to each other as insiders.`);
      if (rug.metadataMutable) add("warn", "The creator can still change the token's name and image.");
      if (rug.transferFeePct > 0) add("bad", `Every transfer pays a ${rug.transferFeePct}% fee.`);
      if (rug.risks.some((x) => /creator.*rug/i.test(x.name))) add("bad", "RugCheck says this token's creator has rugged tokens before.");
      // RugCheck's own findings not already covered above.
      const covered = /holder concentration|single holder|creator.*rug|mutable metadata|freeze authority|mint authority|transfer fee/i;
      for (const x of rug.risks) {
        if (covered.test(x.name)) continue;
        add(x.level === "danger" ? "bad" : "warn", `${x.name}${x.value ? ` (${x.value})` : ""}: ${x.description}`);
      }
    }
    // The website's age (siteage.js): a warning when it was registered days ago, else a note.
    if (c.site?.line) add(c.site.line.level, c.site.line.text);
    const rank = { bad: 0, warn: 1, ok: 2, info: 3 };
    return out.sort((a, b) => rank[a.level] - rank[b.level]);
  }

  function safetyPanel(c) {
    const head = h("div", { class: "shead" });
    const list = h("ul", { class: "checks" });
    const src = h("p", { class: "src", hidden: true });
    const who = h("p", { class: "launcher", hidden: true }); // the launcher wallet, when known
    const foot = h("div", { class: "pfoot" });
    const el = h("div", { style: { display: "flex", flexDirection: "column", height: "100%" } }, head, list, who, src, foot);
    const ICON = { bad: "close", warn: "warn", ok: "check", info: "globe" };
    let all = false, more = null;
    function update() {
      const checks = safetyChecks(c);
      const risks = checks.filter((x) => x.level === "bad" || x.level === "warn").length, bad = checks.some((x) => x.level === "bad");
      const passed = checks.filter((x) => x.level === "ok").length;
      if (!checks.some((x) => x.level !== "info")) head.replaceChildren(h("b", { class: "wait" }, "Checking…"), h("span", {}, "Reading the mint on Solana"));
      else head.replaceChildren(
        risks ? h("b", { class: bad ? "bad" : "warn" }, `${risks} risk${risks > 1 ? "s" : ""}`) : h("b", { class: "ok" }, "Looks clean"),
        h("span", {}, `${passed} check${passed === 1 ? "" : "s"} passed`));
      const shown = all ? checks : checks.slice(0, 3);
      list.replaceChildren(...shown.map((x) => h("li", { class: `ck ${x.level}`, title: x.text }, h("span", { class: "ic" }, icon(ICON[x.level])), h("span", { class: "t" }, x.text))));
      src.hidden = !all;
      const wallet = c.developer || c.rug?.creator;
      who.hidden = !chainabuse(wallet);
      if (!who.hidden) who.replaceChildren("Launcher ", link(solscan(wallet), F.short(wallet)), " · ", link(chainabuse(wallet), "Check on Chainabuse"));
      if (!more) more = moreButton(el, checks.length, "checks", (a) => { all = a; update(); });
      more.btn.hidden = checks.length <= 3 && !checks.some((x) => x.text.length > 46);
      foot.replaceChildren(more.btn, h("span", {}, `${c.rug ? "Checks by RugCheck and Solana" : "Checked on Solana"}${c.site?.status === "ok" ? "; site age from RDAP" : ""}`));
    }
    update();
    return { el, update, note: (text) => { src.textContent = text; } };
  }

  // Trade links only (Buy is switched off in settings).
  function tradeOnly(c) {
    const [main, ...rest] = self.MS_tradeLinks(settings, { mint: c.address, launchpad: c.launchpad?.id });
    if (!main) return h("p", { class: "muted" }, "No trading site is switched on in settings.");
    return h("div", { class: "trade-only", style: { height: "100%" } },
      h("p", { class: "lead" }, `Trade $${symOf(c)} on the sites you chose in settings.`),
      h("div", { class: "alts" }, rest.map((p) => link(p.url, p.name, "ghost"))),
      h("div", { class: "go" }, link(main.url, `Trade on ${main.name}`, "cta")));
  }

  // ---- trade panel in the post ------------------------------------------------------
  // Clicking Trade on the card opens a wide trade panel inside the post, under its text,
  // where X puts a link's preview: the token, CoinGecko's price chart, and Buy / Sell
  // with the user's own wallet. Trading sites refuse to be framed inside X, so this is
  // Mintsight's own panel; their links sit at its foot.
  const POST_TEXT = '[data-testid="tweetText"], article [dir="auto"][lang], article div[dir="auto"].whitespace-pre-wrap';
  const terminals = new WeakMap(); // post text element -> { host, mint }
  let cardAnchor = null; // the element the open card was opened from

  // The post text an element sits in, or null (a bio, a name, the card itself).
  function postTextOf(el) {
    const t = el?.closest?.(POST_TEXT);
    return t && t.closest("article") ? t : null;
  }

  // Keep X from acting on what happens in the panel: a click would open the post, and
  // keys typed in its amount box would be read as X's shortcuts (l likes, r replies).
  const SWALLOW = ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend", "keydown", "keyup", "keypress", "input", "paste"];

  // The amount buttons the user set (settings page), or the defaults when a list is unusable.
  const PRESET_MAX = { buyPresetsSol: 10_000, buyPresetsUsd: 1_000_000, sellPresetsPct: 100 };
  function presets(key) {
    const list = settings[key];
    const ok = Array.isArray(list) && list.length >= 1 && list.length <= 4 && list.every((n) => Number.isFinite(n) && n > 0 && n <= PRESET_MAX[key]);
    return ok ? list : self.MS_DEFAULTS[key];
  }
  // 0.00005, not 5e-5.
  const numText = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 9, useGrouping: false });

  function openTerminal(c, textEl, { quiet = false } = {}) {
    if (self.MS_FLAGS?.features?.trade === false) return false;
    const had = terminals.get(textEl);
    if (had?.host.isConnected) {
      if (had.mint === c.address) { if (!quiet) had.host.scrollIntoView({ block: "nearest", behavior: "smooth" }); return true; }
      had.host.remove();
    }
    loadFonts();
    const host = document.createElement("mintsight-trade");
    host.style.cssText = "all: initial; display: block; margin-top: 12px;";
    for (const type of SWALLOW) host.addEventListener(type, (e) => e.stopPropagation());
    const root = host.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [cardSheet];

    const tag = c.verdict?.tag, tone = toneOfTag(tag), word = VERDICT_WORDS[tag] || "Unclear";
    const panel = h("div", { class: "card term", role: "region", "aria-label": `Trade ${c.symbol || "token"}` });
    theme(panel);
    panel.dataset.tone = tone;
    const change = c.priceChange?.h24 != null ? Number(c.priceChange.h24) : null;
    const chart = priceChart(c);
    const trade = buySection(c, { heading: false });
    const remove = () => { host.remove(); terminals.delete(textEl); autoClosed.add(postKey(textEl, c.address)); };

    panel.append(
      h("div", { class: "thead" },
        coinEl(c.address, c.symbol, c.image, 32),
        h("div", { class: "tname" },
          h("span", { class: "nm", title: c.name }, c.name || c.symbol),
          h("span", { class: "sym" }, `$${symOf(c)}`), socialLinks(c),
          c.verdict ? [seal(c.verdict.tag === "only" ? "1" : c.launchRank ? String(c.launchRank) : "?", 20, tone, word), h("span", { class: "vw" }, word)] : null),
        h("span", { class: "tprice" }, F.price(c.priceUsd), " ",
          h("span", { class: change > 0 ? "up" : change < 0 ? "down" : "flat" }, change == null ? "" : `${change >= 0 ? "▲" : "▼"} ${Math.abs(change).toFixed(1)}%`)),
        closeBtn(remove, "Close trade panel")),
      chart.el,
      trade.el,
      switchHint(textEl, c) || "", // null when there's no hint; append would print it
      h("div", { class: "foot" }, credit(c), h("span", { class: "also" }, alsoOn(c))),
    );
    root.append(panel);
    textEl.insertAdjacentElement("afterend", host);
    terminals.set(textEl, { host, mint: c.address });
    trade.show();
    chart.load("1D");

    // Decimals and mint authority come from Solana; the card may already have them.
    if (!c.onchain) {
      send({ type: "mintCheck", mint: c.address }).then((res) => {
        if (res.ok && res.data.isMint) { c.onchain = res.data; trade.update(); }
      });
    }
    if (!quiet) requestAnimationFrame(() => host.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    return true;
  }

  // ---- choosing the panel's token ---------------------------------------------------
  // A post can name several tokens. Clicking one of them, when the post has a trade panel
  // (or panels open on their own), shows that token in the panel instead of opening X's
  // search. With no panel and the setting off, X handles the click as usual.
  const labelOf = (it) => (it.kind === "ticker" ? `$${it.value}` : F.short(it.picked || it.value));
  function tokensIn(textEl) {
    const out = new Map(); // what the mention resolves to -> mention
    for (const it of items) {
      if (!isConfirmed(it) || !it.node.isConnected || postTextOf(it.node.parentElement) !== textEl) continue;
      const k = it.picked || (it.kind === "mint" ? it.value : tickerMint.get(it.value) || `$${it.value}`);
      if (!out.has(k)) out.set(k, it);
    }
    return out;
  }
  function switchHint(textEl, c) {
    const others = [...tokensIn(textEl)].filter(([k]) => k !== c.address).map(([, it]) => labelOf(it));
    if (!others.length) return null;
    const names = others.length > 2 ? `${others.slice(0, 2).join(", ")} or another` : others.join(" or ");
    return h("div", { class: "swap" }, `Click ${names} in the post to show it here`);
  }
  const switching = new WeakMap(); // post text element -> request key being loaded
  window.addEventListener("click", (e) => {
    if (!isOn() || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!(e.target instanceof Element) || e.target.closest(".mintsight-chip")) return; // a chip copies its address
    const link = e.target.closest("a");
    const byLink = link && items.find((it) => it.anchor === link && it.node.isConnected);
    const hit = byLink ? { it: byLink } : itemAt(e.clientX, e.clientY);
    if (!hit || !isConfirmed(hit.it)) return;
    const post = postTextOf(hit.it.node.parentElement);
    if (!post) return;
    const panel = terminals.get(post);
    if (!panel?.host.isConnected && !(on("openTrade") && on("walletBuy"))) return;
    e.preventDefault();
    e.stopPropagation();
    close();
    const req = requestFor(hit.it);
    const key = reqKey(req);
    if (switching.get(post) === key) return;
    switching.set(post, key);
    if (panel?.host.isConnected) panel.host.style.opacity = ".55";
    fetchReport(req).then((res) => {
      if (switching.get(post) !== key) return; // another token was clicked since
      switching.delete(post);
      const now = terminals.get(post);
      if (now?.host.isConnected) now.host.style.opacity = "";
      if (!res.ok || !post.isConnected) return;
      const r = res.data;
      const c = r.candidates.find((x) => x.address === r.selected) || r.candidates[0];
      if (!c) return;
      autoClosed.delete(postKey(post, c.address));
      autoSeen.add(post); // the user chose: the automatic pick doesn't replace it
      openTerminal(c, post);
    });
  }, true);

  // ---- the trade panel on its own ("Open the trade panel right away") ---------------
  // Each post on screen that names a Solana token gets the trade panel under its text,
  // for its first token (one the author picked comes first). Reports load one at a time,
  // so scrolling a busy feed doesn't flood CoinGecko; a panel the user closes stays
  // closed for that post, even when X redraws it.
  const autoSeen = new WeakSet(); // post text elements already queued
  const autoClosed = new Set(); // postKey()s
  const autoQueue = [];
  let autoBusy = false;
  const postKey = (textEl, mint) => {
    const art = textEl.closest("article");
    const link = art?.querySelector('a[href*="/status/"] time')?.closest("a")?.getAttribute("href") || textEl.textContent.slice(0, 200);
    return `${link}|${mint}`;
  };
  const nearScreen = (el) => { const r = el.getBoundingClientRect(); return r.bottom > -200 && r.top < innerHeight + 200; };

  function autoTrade() {
    if (!on("openTrade") || !on("walletBuy")) return;
    const pick = new Map(); // post text element -> request
    const byAuthor = new Set();
    for (const it of items) {
      if (!isConfirmed(it) || !it.node.isConnected) continue;
      const post = postTextOf(it.node.parentElement);
      if (!post || autoSeen.has(post)) continue;
      const authors = !!it.picked && !it.xPick;
      if (pick.has(post) && (byAuthor.has(post) || !authors)) continue;
      pick.set(post, requestFor(it));
      if (authors) byAuthor.add(post);
    }
    // A post with only a pasted address: the chip Mintsight made from it.
    for (const chip of document.querySelectorAll(".mintsight-chip[data-mint]")) {
      const post = postTextOf(chip);
      if (post && !autoSeen.has(post) && !pick.has(post)) pick.set(post, { focus: chip.dataset.mint });
    }
    for (const [post, req] of pick) { autoSeen.add(post); autoQueue.push([post, req]); }
    pumpAuto();
  }

  // Posts already scanned don't repaint as they scroll back into view: look again.
  let autoScroll = null;
  addEventListener("scroll", () => {
    if (!on("openTrade") || autoScroll) return;
    autoScroll = setTimeout(() => { autoScroll = null; autoTrade(); }, 300);
  }, { passive: true, capture: true });

  async function pumpAuto() {
    if (autoBusy) return;
    autoBusy = true;
    while (autoQueue.length && on("openTrade") && on("walletBuy")) {
      const [post, req] = autoQueue.shift();
      // Scrolled away before its turn: it's queued again when it's back on screen.
      if (!post.isConnected || !nearScreen(post)) { autoSeen.delete(post); continue; }
      if (terminals.get(post)?.host.isConnected) continue;
      const res = await fetchReport(req);
      if (!res.ok || !post.isConnected) continue;
      const r = res.data;
      const c = r.candidates.find((x) => x.address === r.selected) || r.candidates[0];
      if (c && !autoClosed.has(postKey(post, c.address)) && !terminals.get(post)?.host.isConnected) openTerminal(c, post, { quiet: true });
    }
    autoBusy = false;
  }

  // CoinGecko's price history for the token's main pool, as a line with a readout. A click
  // on the readout switches it between price and market cap, for every chart in this tab.
  let chartShowsCap = false;
  function priceChart(c) {
    const RANGES = ["1H", "1D", "1W", "1M"];
    const W = 500, H = 76;
    let range = "1D", points = [], seq = 0;
    // Market cap moves with price at a fixed supply: supply = market cap / price, from the
    // same CoinGecko read. No supply known: the readout stays on price.
    const capNow = c.marketCap ?? c.fdv, supply = capNow > 0 && c.priceUsd > 0 ? capNow / c.priceUsd : null;
    const val = (p) => (chartShowsCap && supply ? F.usd(p * supply) : F.price(p));
    const label = () => (chartShowsCap && supply ? "MC " : "");
    const readout = h("button", { class: "ch-read", type: "button", disabled: !supply,
      title: supply ? "Switch between price and market cap" : "", onclick: () => {
        chartShowsCap = !chartShowsCap;
        readout.setAttribute("aria-pressed", String(chartShowsCap));
        summary();
      } }, " ");
    readout.setAttribute("aria-pressed", String(!!(chartShowsCap && supply)));
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", class: "ch-svg", role: "img" });
    const box = h("div", { class: "ch-box" }, svg);
    const btns = RANGES.map((r) => h("button", { class: "seg-b", type: "button", "aria-pressed": String(r === range), onclick: () => load(r) }, r));
    const el = h("section", { class: "chart" }, h("div", { class: "ch-top" }, readout, h("div", { class: "seg sm", role: "group", "aria-label": "Chart range" }, btns)), box);

    const summary = () => {
      if (points.length < 2) return;
      const first = points[0][1], lastP = points[points.length - 1][1];
      const pct = (lastP / first - 1) * 100;
      readout.replaceChildren(label(), h("b", {}, val(lastP)), " ", h("span", { class: pct > 0 ? "up" : pct < 0 ? "down" : "flat" }, `${F.pct(pct)} ${range}`));
    };
    function draw() {
      svg.replaceChildren();
      if (points.length < 2) { box.dataset.empty = "1"; return; }
      delete box.dataset.empty;
      const t0 = points[0][0], t1 = points[points.length - 1][0];
      const ps = points.map((p) => p[1]);
      const lo = Math.min(...ps), hi = Math.max(...ps), pad = (hi - lo) * 0.08 || hi * 0.01 || 1;
      const x = (t) => ((t - t0) / (t1 - t0 || 1)) * W;
      const y = (p) => H - ((p - (lo - pad)) / (hi - lo + 2 * pad)) * H;
      const up = ps[ps.length - 1] >= ps[0];
      const line = points.map(([t, p], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(p).toFixed(1)}`).join("");
      svg.classList.toggle("down", !up);
      svg.append(svgEl("path", { d: `${line}L${W},${H}L0,${H}Z`, class: "ch-area" }), svgEl("path", { d: line, class: "ch-line", "vector-effect": "non-scaling-stroke" }));
      const cross = svgEl("line", { class: "ch-x", y1: 0, y2: H, "vector-effect": "non-scaling-stroke", visibility: "hidden" });
      svg.append(cross);
      svg.setAttribute("aria-label", `${c.symbol || "Token"} price over ${range}: from ${F.price(ps[0])} to ${F.price(ps[ps.length - 1])}`);
      box.onpointermove = (e) => {
        const r = box.getBoundingClientRect();
        const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0);
        let best = points[0];
        for (const p of points) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
        cross.setAttribute("x1", x(best[0])); cross.setAttribute("x2", x(best[0])); cross.setAttribute("visibility", "visible");
        const when = new Date(best[0]);
        readout.replaceChildren(label(), h("b", {}, val(best[1])), " ", h("span", { class: "muted" },
          range === "1H" || range === "1D" ? when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : when.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit" })));
      };
      box.onpointerleave = () => { cross.setAttribute("visibility", "hidden"); summary(); };
      summary();
    }
    async function load(r) {
      range = r;
      btns.forEach((b) => b.setAttribute("aria-pressed", String(b.textContent === r)));
      const pool = c.mainPool?.address;
      if (!pool) { readout.textContent = "No pool to chart yet."; points = []; draw(); return; }
      const mine = ++seq;
      box.classList.add("loading");
      const res = await send({ type: "chart", pool, token: c.address, range: r });
      if (mine !== seq) return;
      box.classList.remove("loading");
      if (!res.ok) { readout.textContent = `Chart unavailable: ${res.error}`; points = []; draw(); return; }
      points = res.data;
      if (points.length < 2) readout.textContent = "Not enough trades to chart yet.";
      draw();
    }
    return { el, load };
  }

  // ---- buy with the user's own wallet -------------------------------------------
  // The card asks Jupiter for a quote (background worker), the user's wallet signs the
  // swap in its own window (src/content/wallet.js, in X's page), and Jupiter submits it.
  // Mintsight never holds keys or moves funds without the wallet's approval.

  let wallet = null; // { name, address } once connected, for this tab
  let walletBals = null; // { key, at, list }: what the wallet can pay with
  const SOL_MINT = "So11111111111111111111111111111111111111112";
  const SOL_RESERVE = 10_000_000n; // 0.01 SOL left for network fees
  // "1.5" in a token with 6 decimals -> 1500000n; null if it isn't a positive amount.
  function toRaw(text, decimals) {
    const m = String(text || "").trim().replace(",", ".").match(/^(\d*)(?:\.(\d*))?$/);
    if (!m || (!m[1] && !m[2])) return null;
    const frac = (m[2] || "").slice(0, decimals).padEnd(decimals, "0");
    const raw = BigInt((m[1] || "0") + frac);
    return raw > 0n ? raw : null;
  }
  const fromRaw = (raw, decimals) => Number(raw) / 10 ** decimals;
  const fmtAmt = (n) => n.toLocaleString("en-US", { maximumFractionDigits: n >= 1000 ? 0 : n >= 1 ? 4 : 6 });
  let walletSeq = 0;
  // Talks to wallet.js over Mintsight's sealed line (channel.js), never window.postMessage.
  function walletAsk(op, args = {}, ms = 120_000) {
    const line = globalThis.MS_CHANNEL?.wallet;
    if (!line?.open) return Promise.resolve({ ok: false, error: "Mintsight can't reach wallets on this page. Refresh it." });
    const id = `w${++walletSeq}-${crypto.randomUUID()}`;
    return new Promise((resolve) => {
      const done = (r) => { clearTimeout(t); stop(); resolve(r); };
      const stop = line.listen((d) => { if (d?.id === id) done(d); });
      const t = setTimeout(() => done({ ok: false, error: op === "list" ? "Mintsight can't see wallets on this page. Refresh it." : "The wallet didn't answer." }), ms);
      line.post({ ...args, id, op });
    });
  }
  // After a reload, the wallet the user connected last time is connected again without a
  // prompt, if it still trusts x.com (wallet.js restore). Mintsight keeps only the wallet's
  // name in its own storage, never an address or key: the address comes from the wallet
  // each time, and every swap is still approved in the wallet's window. Disconnect forgets it.
  let restoring = null, restoreAt = 0;
  function restoreWallet() {
    if (wallet) return Promise.resolve(wallet);
    if (restoring) return restoring;
    if (Date.now() - restoreAt < 10_000) return Promise.resolve(null); // wallets may still be loading: try again later
    restoreAt = Date.now();
    restoring = (async () => {
      const { wallet: name, walletKind: kind } = await chrome.storage.local.get({ wallet: "", walletKind: "" }).catch(() => ({ wallet: "" }));
      if (!name) return null;
      if (kind === "mintsight") {
        const address = await burnerAddress();
        if (address && !wallet) wallet = { name: BURNER, address, kind: "burner" };
        return wallet;
      }
      const r = await walletAsk("restore", { name }, 5000);
      if (r.ok && r.data?.address && !wallet) { wallet = { name: r.data.name, address: r.data.address }; rememberWallet(wallet); }
      return wallet;
    })().finally(() => { restoring = null; });
    return restoring;
  }
  // Mintsight's popup and side panel show the connected wallet's positions, so the wallet's
  // public address is kept next to its name. An address can't sign or move anything; it
  // only lets the popup read balances. Disconnect (here or in the popup) clears both.
  function rememberWallet(w) { chrome.storage.local.set({ wallet: w.name, walletAddress: w.address, walletKind: w.kind === "burner" ? "mintsight" : "" }).catch(() => {}); }
  function forgetWallet() { chrome.storage.local.set({ wallet: "", walletAddress: "", walletKind: "" }).catch(() => {}); }
  // The Mintsight wallet (src/bg/burner.js): kept in this browser, signs in the background.
  // Known by walletKind, never by name, since any browser wallet can call itself anything.
  const BURNER = "Mintsight wallet";
  async function burnerAddress() {
    const { burner } = await chrome.storage.local.get({ burner: null }).catch(() => ({ burner: null }));
    return typeof burner?.address === "string" ? burner.address : null;
  }
  // Trade panels in this tab redraw when the wallet comes or goes from elsewhere.
  const walletWatchers = new Set();
  const tellWatchers = () => { for (const f of walletWatchers) { try { f(); } catch {} } };
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local") return;
    // The Mintsight wallet was removed in the toolbar menu.
    if (ch.burner && !ch.burner.newValue && wallet?.kind === "burner") { wallet = null; walletBals = null; tellWatchers(); return; }
    if (!ch.wallet && !ch.walletAddress) return;
    const name = ch.wallet ? ch.wallet.newValue : wallet?.name;
    if (!name) { if (wallet) { wallet = null; walletBals = null; tellWatchers(); } return; }
    // Another wallet chosen (in the toolbar menu or another tab): use that one here too.
    const addr = ch.walletAddress?.newValue;
    if (wallet && wallet.name === name && (!addr || wallet.address === addr)) return;
    wallet = null; walletBals = null;
    restoreAt = 0;
    restoreWallet().then(() => tellWatchers());
  });
  // The popup and side panel connect through this tab: wallets only reach web pages,
  // not Mintsight's own pages. The wallet's window still asks the user to approve.
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return false; // Mintsight's own pages only
    if (msg?.type === "walletList") {
      walletAsk("list", {}, 4000).then((r) => reply(r.ok ? { ok: true, data: { wallets: r.data, connected: wallet } } : r));
      return true;
    }
    if (msg?.type === "walletConnect" && typeof msg.name === "string") {
      walletAsk("connect", { name: msg.name.slice(0, 40) }).then((r) => {
        if (r.ok && r.data?.address) { wallet = r.data; walletBals = null; rememberWallet(wallet); tellWatchers(); }
        reply(r);
      });
      return true;
    }
    // A swap from the side panel's trade sheet, for the wallet connected here. The wallet's
    // own window shows it and asks the user to approve; nothing is signed without that.
    if (msg?.type === "walletSign" && typeof msg.transaction === "string" && typeof msg.address === "string") {
      restoreWallet().then(() => {
        if (!wallet || wallet.kind === "burner" || wallet.address !== msg.address) {
          reply({ ok: false, code: "not_connected", error: "That wallet isn't connected on this X tab. Connect it again from the panel." });
          return;
        }
        walletAsk("sign", { name: wallet.name, address: wallet.address, transaction: msg.transaction }).then(reply);
      });
      return true;
    }
    return false;
  });
  // Buys made in Mintsight, for gain and loss in the popup: kept on this computer only.
  async function recordBuy(entry) {
    const { buys } = await chrome.storage.local.get({ buys: [] }).catch(() => ({ buys: [] }));
    const list = Array.isArray(buys) ? buys : [];
    list.push(entry);
    await chrome.storage.local.set({ buys: list.slice(-300) }).catch(() => {});
  }
  const money = (n) => (n == null || !isFinite(n) ? "—" : n >= 1000 ? F.usd(n) : `$${n.toFixed(n < 1 ? 3 : 2)}`);
  const tokenAmount = (raw, decimals) => {
    if (raw == null || decimals == null) return null;
    const n = Number(raw) / 10 ** decimals;
    return n >= 1e6 ? F.count(Math.round(n)) : n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : n >= 1 ? 2 : 6 });
  };
  // A dollar stablecoin pays in dollar amounts ($5 / $10 / $25).
  const isStable = (b) => /^(USDC|USDT|PYUSD|USDS|USDG|USD1|USDE|USD\*)$/i.test(b?.symbol || "") || (b?.priceUsd > 0.97 && b?.priceUsd < 1.03 && /USD/i.test(b?.symbol || ""));

  // Reasons to think twice. The first shows above the button, which then reads "Buy anyway".
  function buyWarnings(c) {
    const w = [];
    if (c.rug?.rugged) w.push(["bad", "RugCheck marks this token as rugged."]);
    if (c.honeypot === true || c.honeypot === "yes") w.push(["bad", "It's flagged as a honeypot: you may not be able to sell."]);
    if (c.verdict?.tag === "copycat") w.push(["warn", c.liquidity != null && c.liquidity < 10_000 ? `A copy with ${F.usd(c.liquidity)} liquidity. You may not be able to sell.` : "This looks like a copy of an earlier token with the same ticker."]);
    // Solana's answer when it's in; until then CoinGecko's ("yes", "no" or an address).
    const live = (k) => (c.onchain ? c.onchain[k] : c[k] && c[k] !== "no" && c[k] !== "unknown" ? c[k] : null);
    if (live("mintAuthority")) w.push(["warn", "Its creator can still mint more tokens."]);
    if (live("freezeAuthority")) w.push(["warn", "Its creator can freeze holders' tokens."]);
    if (c.liquidity != null && c.liquidity < 10_000 && c.verdict?.tag !== "copycat") w.push(["warn", `Liquidity is thin (${F.usd(c.liquidity)}), so the price can move a lot.`]);
    return w;
  }

  // Buying and selling from the card or the trade panel, with the user's own wallet.
  // Buy: pay with SOL or any token the wallet holds. Sell: the card's token for SOL.
  // Jupiter quotes and routes; the wallet signs; Mintsight never holds keys.
  // Mintsight's Jupiter referral fee, said wherever a buy is made (referrals.js).
  function feePct() {
    const r = self.MS_REFERRALS || {};
    return r.jupiterAccount && r.jupiterFeeBps >= 50 && r.jupiterFeeBps <= 255 ? `${+(r.jupiterFeeBps / 100).toFixed(2)}%` : "";
  }
  const feeNote = () => (feePct() ? `, ${feePct()} fee` : "");

  function buySection(c) {
    const SOL_PAY = { mint: SOL_MINT, symbol: "SOL", name: "Solana", decimals: 9, raw: null, priceUsd: null, image: null };
    const tick = (c.symbol || "").replace(/^\$/, "");
    const sym = tick ? `$${tick}` : "this token";
    let mode = "buy";
    let pay = SOL_PAY; // buy: what the wallet pays with; raw is its balance once known
    let held = null; // sell: the wallet's balance of this token { raw, decimals }
    let chosen = numText(presets("buyPresetsSol")[0]), spend = toRaw(chosen, 9); // which chip, and smallest units of the input
    let quote = null, quoteKey = null, busy = false, shown = false, timer = null, done = null, choosing = false;

    // What goes in and what comes out, for the current mode.
    const input = () => (mode === "buy" ? pay : { mint: c.address, symbol: tick || "token", decimals: held?.decimals ?? c.onchain?.decimals ?? null, raw: held?.raw ?? null, priceUsd: c.priceUsd });
    const outDecimals = () => (mode === "buy" ? c.onchain?.decimals ?? held?.decimals : 9);
    const outSymbol = () => (mode === "buy" ? tick : "SOL");

    const modeBtns = ["buy", "sell"].map((m) => h("button", { class: "seg-b", type: "button", role: "radio", "aria-checked": String(m === mode), onclick: () => setMode(m) }, m === "buy" ? "Buy" : "Sell"));
    const topRight = h("span", { class: "hint" });
    const chipsRow = h("div", { class: "chips", role: "group", "aria-label": "Amount" });
    const custom = h("input", { class: "other num", type: "text", inputmode: "decimal", placeholder: "Other", "aria-label": "Other amount", maxlength: 16 });
    const quoteRow = h("div", { class: "qrow", "aria-live": "polite" });
    const warnRow = h("div", { class: "wline", hidden: true });
    const btn = h("button", { class: "cta", type: "button", onclick: (e) => go(e) });
    const small = h("p", { class: "small", role: "status" });
    let statusText = "", statusTone = null;

    function say(text, tone) { statusText = text || ""; statusTone = tone || null; done = tone === "ok" ? done : null; drawSmall(); }
    function drawSmall(extra) {
      const warnShowing = !warnRow.hidden;
      small.className = `small${statusTone ? ` ${statusTone}` : ""}`;
      if (statusText || extra) { small.replaceChildren(statusText, extra || ""); small.title = statusText; return; }
      small.title = "";
      small.replaceChildren(...(wallet
        ? [`Wallet ${wallet.address.slice(0, 4)}…${wallet.address.slice(-4)} · ${feePct() ? `${feePct()} Mintsight fee · ` : ""}`, h("button", { class: "linkish", type: "button", onclick: disconnect }, "Disconnect")]
        : warnShowing ? [] : [`You approve every swap in your wallet. Swaps by Jupiter${feeNote()}.`]));
    }

    function setWarnings() {
      const w = mode === "buy" ? buyWarnings(c) : [];
      // Not enough to pay isn't a line here: the balance turns red and the button says so.
      const first = w[0];
      warnRow.hidden = !first;
      if (first) {
        warnRow.className = `wline${first[0] === "bad" ? " bad" : ""}`;
        warnRow.replaceChildren(h("span", {}, first[1]));
        warnRow.title = w.map((x) => x[1]).join("\n");
      }
      drawTop(); label();
      return w;
    }

    function label() {
      const warns = mode === "buy" ? buyWarnings(c) : [];
      btn.disabled = busy;
      if (busy) return;
      btn.className = "cta";
      if (done) { btn.classList.add("done"); btn.replaceChildren(icon("check"), done); return; }
      if (choosing) { btn.classList.add("quiet"); btn.textContent = "Choose a wallet above"; return; }
      if (!wallet) { btn.textContent = "Connect wallet"; return; }
      if (shortfall()) {
        const i = input();
        btn.classList.add("quiet");
        btn.disabled = true;
        btn.textContent = mode === "sell" && i.raw != null && BigInt(i.raw) === 0n ? `No ${sym} to sell` : `Not enough ${i.symbol}`;
        return;
      }
      const verb = mode === "buy" ? (warns.length ? "Buy anyway" : "Buy") : "Sell";
      if (mode === "buy" && warns.length) btn.classList.add("amber");
      btn.textContent = `${verb} with ${wallet.name}`;
    }
    function working(text) { btn.className = "cta quiet"; btn.textContent = text; }
    function forget() {
      held = null;
      pay = SOL_PAY; resetAmount(); drawAll();
      if (shown) refresh();
    }
    function disconnect() {
      wallet = null; walletBals = null;
      forgetWallet();
      forget();
    }
    // Connected or disconnected in the popup or another panel.
    const watch = () => {
      if (!el.isConnected) return walletWatchers.delete(watch);
      if (busy) return;
      if (wallet) { label(); drawSmall(); if (shown) loadBalances(); } else forget();
    };
    walletWatchers.add(watch);

    // Most that can go in: the whole balance, less 0.01 SOL for fees when it's SOL.
    const spendable = (i = input()) => {
      if (i.raw == null) return null;
      const raw = BigInt(i.raw);
      return i.mint === SOL_MINT ? (raw > SOL_RESERVE ? raw - SOL_RESERVE : 0n) : raw;
    };

    // The top row: Buy/Sell, and what the amount is in (Pay with, or what you hold).
    function drawTop() {
      if (mode === "sell") {
        topRight.className = `hint${held?.raw != null && shortfall() ? " low" : ""}`;
        topRight.replaceChildren(held?.raw != null && held.decimals != null ? `You hold ${fmtAmt(fromRaw(BigInt(held.raw), held.decimals))} ${tick}` : wallet ? "" : `Connect to sell ${sym}`);
      } else if (walletBals) {
        topRight.className = "payl";
        // The wallet's balance of the paying token: the button beside it says which one.
        // Red when it can't cover the amount, or is SOL under the 0.01 kept for network fees.
        const bal = pay.raw != null && pay.decimals != null ? fmtAmt(fromRaw(BigInt(pay.raw), pay.decimals)) : null;
        const low = !!shortfall() || (pay.mint === SOL_MINT && pay.raw != null && BigInt(pay.raw) < SOL_RESERVE);
        const tip = `Your ${pay.symbol} balance${pay.mint === SOL_MINT ? ". About 0.01 SOL stays for network fees." : ""}`;
        topRight.replaceChildren(bal != null ? h("span", { class: `bal${low ? " low" : ""}`, title: tip }, bal) : "Pay with", h("button", { class: "payb", type: "button", "aria-haspopup": "listbox", "aria-label": `Pay with ${pay.symbol}, change`, onclick: openSheet },
          coinEl(pay.mint, pay.symbol, pay.image, 20), h("span", { class: "ps" }, pay.symbol), icon("chev")));
      } else {
        topRight.className = "hint";
        topRight.replaceChildren("Amount in SOL");
      }
    }

    // The amount chips: SOL amounts, dollar amounts for a stablecoin, else shares of a balance.
    function chipOptions() {
      const i = input();
      const shares = (of) => presets("sellPresetsPct").map((p) => {
        const text = p >= 100 ? "Max" : `${numText(p)}%`;
        return { key: text, text, raw: (spendable(i) * BigInt(Math.round(p * 100))) / 10_000n, label: of ? `${text} of your ${of}` : undefined };
      });
      if (mode === "sell") return i.raw == null ? null : shares(null);
      if (i.mint === SOL_MINT) return presets("buyPresetsSol").map(numText).map((a) => ({ key: a, text: a, raw: toRaw(a, 9), label: `${a} SOL` }));
      if (isStable(i)) return presets("buyPresetsUsd").map(numText).map((d) => ({ key: `$${d}`, text: `$${d}`, raw: toRaw(d, i.decimals), label: `${d} ${i.symbol}` }));
      return shares(i.symbol);
    }
    function drawChips() {
      if (choosing) return;
      const opts = chipOptions();
      if (!opts) {
        chipsRow.replaceChildren(h("span", { class: "note" }, wallet ? `Checking your ${sym}…` : `Connect your wallet to sell ${sym}.`));
        return;
      }
      custom.classList.toggle("on", chosen === "other");
      chipsRow.replaceChildren(...opts.map((o) => h("button", {
        class: "chip", type: "button", "aria-pressed": String(o.key === chosen), disabled: !o.raw || undefined, "aria-label": o.label || o.text,
        onclick: () => { chosen = o.key; spend = o.raw; custom.value = ""; done = null; drawAll(); refresh(); },
      }, o.text)), custom);
    }
    // Only an amount can be typed: digits and one dot (a comma becomes the dot), with no
    // more decimals than the token has. Anything else is dropped as it's typed or pasted.
    function cleanAmount(text, decimals) {
      const [whole, ...rest] = text.replace(/,/g, ".").replace(/[^\d.]/g, "").split(".");
      if (!rest.length) return whole;
      return `${whole}.${rest.join("").slice(0, decimals ?? 9)}`;
    }
    custom.addEventListener("input", () => {
      const d = input().decimals;
      const clean = cleanAmount(custom.value, d);
      if (clean !== custom.value) {
        const caret = cleanAmount(custom.value.slice(0, custom.selectionStart ?? custom.value.length), d).length;
        custom.value = clean;
        custom.setSelectionRange(caret, caret);
      }
      const raw = d == null ? null : toRaw(custom.value, d);
      if (!raw) return;
      spend = raw; chosen = "other"; done = null;
      chipsRow.querySelectorAll(".chip").forEach((b) => b.setAttribute("aria-pressed", "false"));
      custom.classList.add("on");
      clearTimeout(timer); timer = setTimeout(refresh, 450);
    });

    // A new input starts at its first chip (half of a balance for shares, when 50% is one).
    function resetAmount() {
      custom.value = "";
      const opts = chipOptions();
      if (!opts) { chosen = null; spend = null; return; }
      const pick = opts.find((o) => o.key === "50%") || opts[0];
      chosen = pick.key; spend = pick.raw;
    }
    function drawAll() { drawTop(); drawChips(); setWarnings(); label(); drawSmall(); }

    function setPay(p) {
      pay = p; done = null;
      resetAmount(); drawAll();
      if (shown) refresh();
    }
    function setMode(m) {
      if (busy || m === mode) return;
      mode = m; done = null;
      modeBtns.forEach((b, i) => b.setAttribute("aria-checked", String(["buy", "sell"][i] === m)));
      quote = null; quoteRow.replaceChildren(); say("");
      resetAmount(); drawAll();
      if (shown) refresh();
    }

    // Pay with: a sheet over the card with the wallet's tokens, their balances, and which
    // can't cover the amount. Never a native <select>.
    function openSheet() {
      const card = btn.getRootNode()?.querySelector?.(".card") || btn.closest(".card");
      if (!card || !walletBals) return;
      card.querySelector(".sheet")?.remove();
      const rows = walletBals.list.filter((b) => !b.held && b.mint !== c.address);
      const needUsd = spend && pay.priceUsd ? fromRaw(spend, pay.decimals) * pay.priceUsd : null;
      const needText = spend ? `${fmtAmt(fromRaw(spend, pay.decimals))} ${pay.symbol}` : "";
      const q = h("input", { type: "search", placeholder: "Search your tokens", "aria-label": "Search your tokens" });
      const ul = h("ul", { class: "plist", role: "listbox", "aria-label": "Pay with" });
      const shut = () => { sheet.remove(); btn.focus(); };
      const draw = () => {
        const f = q.value.trim().toLowerCase();
        const list = rows.filter((b) => !f || `${b.symbol} ${b.name}`.toLowerCase().includes(f));
        if (!list.length) { ul.replaceChildren(h("li", { class: "sh-empty" }, f ? "No token in your wallet matches." : "Nothing in this wallet to pay with.")); return; }
        ul.replaceChildren(...list.map((b) => {
          const sel = b.mint === pay.mint;
          const short = needUsd != null && b.usd != null && (b.mint === SOL_MINT ? spendable({ mint: SOL_MINT, raw: b.raw }) < BigInt(Math.ceil((needUsd / (b.priceUsd || Infinity)) * 1e9)) : b.usd < needUsd);
          return h("li", {}, h("button", { class: "prow", type: "button", role: "option", "aria-selected": String(sel),
            onclick: () => { shut(); setPay({ mint: b.mint, symbol: b.symbol || "token", name: b.name, decimals: b.decimals, raw: b.raw, priceUsd: b.priceUsd, image: b.image }); } },
            coinEl(b.mint, b.symbol, b.image, 28),
            h("div", { class: "pn" }, h("b", {}, b.symbol || "?"), short ? h("span", { class: "warn" }, `Not enough for ${needText}`) : h("span", {}, b.name || "")),
            h("div", { class: "pb" }, h("b", {}, fmtAmt(b.amount)), h("span", {}, money(b.usd))),
            h("span", { class: "pchk" }, sel ? icon("check") : null)));
        }));
      };
      q.addEventListener("input", draw);
      const sheet = h("div", { class: "sheet", role: "dialog", "aria-label": "Pay with" },
        h("div", { class: "sh-top" }, h("b", {}, "Pay with"), closeBtn(shut)),
        h("label", { class: "search" }, icon("search"), q),
        h("div", { class: "sh-cols" }, h("span", {}, "In your wallet"), h("span", {}, "Balance")),
        ul,
        h("p", { class: "sh-note" }, "Other tokens are swapped in the same trade. You still approve once."));
      sheet.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } });
      draw();
      card.append(sheet);
      q.focus();
    }

    // The connected wallet's balances: what it can pay with, and how much of this token it holds.
    async function loadBalances(force) {
      if (!wallet) return;
      const key = `${wallet.address}:${c.address}`;
      if (force || !walletBals || walletBals.key !== key || Date.now() - walletBals.at > 60_000) {
        const res = await send({ type: "balances", owner: wallet.address, also: c.address });
        if (!res.ok || !wallet) { say(res.error ? `Couldn't read the wallet's balances: ${res.error}` : "", "warn"); return; }
        walletBals = { key, at: Date.now(), list: res.data };
      }
      const mine = walletBals.list.find((b) => b.held && b.mint === c.address);
      held = mine ? { raw: mine.raw, decimals: mine.decimals ?? c.onchain?.decimals ?? null } : { raw: "0", decimals: c.onchain?.decimals ?? null };
      const list = walletBals.list.filter((b) => !b.held && b.mint !== c.address);
      const keep = list.find((b) => b.mint === pay.mint) || list[0];
      if (keep) pay = { mint: keep.mint, symbol: keep.symbol || "token", name: keep.name, decimals: keep.decimals, raw: keep.raw, priceUsd: keep.priceUsd, image: keep.image };
      resetAmount(); drawAll();
      if (shown) refresh();
    }

    // Can the wallet cover this? null when it can, or why not.
    function shortfall() {
      const i = input();
      if (i.raw == null || !spend) return null;
      if (spend <= spendable(i)) return null;
      if (mode === "sell" && BigInt(i.raw) === 0n) return `This wallet holds no ${sym}.`;
      return `Not enough ${i.symbol}.`;
    }
    const order = (taker) => ({ type: "buyOrder", mint: mode === "buy" ? c.address : SOL_MINT, inputMint: input().mint, amount: String(spend), ...(taker ? { taker } : {}) });

    // A price-only quote (no wallet needed), with CoinGecko's price as a cross-check.
    async function refresh() {
      setWarnings(); drawSmall();
      if (!spend) {
        quote = null;
        const i = input();
        quoteRow.replaceChildren(mode === "sell" && i.raw == null ? "" : h("span", { class: "warn" }, mode === "sell" ? `This wallet holds no ${sym} to sell.` : `Nothing to spend: this wallet has no ${i.symbol} to spare.`));
        return;
      }
      const key = `${mode}:${input().mint}:${spend}`;
      quoteKey = key;
      if (!busy && /^Not enough |holds no/.test(statusText)) say(""); // an older "not enough" no longer applies
      quoteRow.replaceChildren(h("span", { class: "muted" }, "Getting a quote from Jupiter…"));
      const res = await send(order());
      if (quoteKey !== key) return;
      if (!res.ok) { quote = null; quoteRow.replaceChildren(h("span", { class: "warn", title: res.error || "" }, res.error || "No quote.")); return; }
      quote = res.data;
      showQuote();
    }
    function showQuote() {
      if (!quote) return;
      const i = input();
      const got = tokenAmount(quote.outAmount, outDecimals());
      const left = h("span", {}, "You get ≈ ", h("b", { class: "num" }, got ? `${got} ${outSymbol()}`.trim() : money(quote.outUsd)), got && quote.outUsd ? h("span", { class: "muted num" }, ` (${money(quote.outUsd)})`) : null);
      // Jupiter's price per token against CoinGecko's: what a buy pays, what a sale gets.
      const dec = c.onchain?.decimals ?? held?.decimals;
      const tokens = mode === "buy" ? Number(quote.outAmount) : Number(spend);
      const usd = mode === "buy" ? quote.inUsd : quote.outUsd;
      let check = null;
      if (dec != null && usd && c.priceUsd > 0 && tokens > 0) {
        const per = usd / (tokens / 10 ** dec);
        const diff = (per / c.priceUsd - 1) * 100;
        const bad = mode === "buy" ? diff > 3 : diff < -3;
        const text = Math.abs(diff) < 0.05 ? "Same as CoinGecko price"
          : diff > 100 ? `${(per / c.priceUsd).toFixed(per / c.priceUsd >= 10 ? 0 : 1)}× CoinGecko price`
          : `${Math.abs(diff).toFixed(1)}% ${diff > 0 ? "above" : "below"} CoinGecko price`;
        check = { bad, text };
      }
      const impact = quote.priceImpactPct;
      const right = check?.bad ? h("span", { class: "r warn" }, check.text)
        : impact != null ? h("span", { class: `r${impact > 3 ? " warn" : ""}` }, `Impact ${impact < 0.01 ? "<0.01" : impact.toFixed(impact < 10 ? 1 : 0)}%`) : null;
      quoteRow.title = [
        i.raw != null && i.decimals != null ? `${mode === "buy" ? "Pay" : "Sell"} ${fmtAmt(fromRaw(spend, i.decimals))} ${i.symbol}${quote.inUsd ? ` (${money(quote.inUsd)})` : ""}` : null,
        check?.text, impact != null ? `Price impact ${impact.toFixed(2)}%` : null, quote.route?.length ? `via ${[...new Set(quote.route)].slice(0, 2).join(", ")}` : null,
        `Slippage ${Number(settings.slippageBps) ? "" : "Auto "}${Number(quote.slippageBps) > 0 ? `${quote.slippageBps / 100}%` : ""}`.trim(), quote.tipLamports ? `Jito tip ${quote.tipLamports / 1e9} SOL` : "Fee and tip: Auto",
      ].filter(Boolean).join(" · ");
      quoteRow.replaceChildren(left, right);
      setWarnings(); drawSmall();
    }

    async function connect() {
      const listed = await walletAsk("list", {}, 4000);
      const mine = await burnerAddress();
      const found = (listed.ok ? listed.data : []).filter((w) => w.name !== BURNER);
      if (mine) found.push({ name: BURNER, icon: null, burner: true });
      if (!found.length && !listed.ok) { say(listed.error, "warn"); return false; }
      if (!found.length) { say("No Solana wallet found. Install Phantom, Solflare or Backpack, or create a Mintsight wallet in Mintsight's toolbar menu.", "warn"); return false; }
      const { wallet: saved } = await chrome.storage.local.get({ wallet: "" }).catch(() => ({ wallet: "" }));
      let name = found.length === 1 ? found[0].name : found.find((w) => w.name === saved)?.name;
      if (!name) {
        // Several wallets: one pill each, where the amount chips were.
        name = await new Promise((resolve) => {
          choosing = true; busy = false; label(); busy = true;
          chipsRow.replaceChildren(h("div", { class: "wallets", style: { marginTop: "0", flex: "1" } }, found.map((w) =>
            h("button", { class: "wpick", type: "button", onclick: () => { choosing = false; working("Connecting…"); resolve(w.name); } },
              w.icon ? h("img", { src: w.icon, alt: "" }) : null, w.name))));
        });
        drawChips();
      }
      if (name === BURNER && mine) {
        wallet = { name: BURNER, address: mine, kind: "burner" };
        rememberWallet(wallet);
        say("");
        return true;
      }
      say(`Approve the connection in ${name}…`);
      const r = await walletAsk("connect", { name });
      if (!r.ok) { say(r.rejected ? "Connection cancelled." : r.error, r.rejected ? null : "warn"); return false; }
      wallet = r.data;
      rememberWallet(wallet);
      say("");
      return true;
    }

    async function go(e) {
      if (busy) return;
      // The Mintsight wallet has no window of its own to approve in: the click on this
      // button is the approval, so it must be a real one, not a script's.
      if (wallet?.kind === "burner" && !e?.isTrusted) return;
      if (done) { done = null; label(); }
      busy = true; btn.disabled = true;
      try {
        if (!wallet) { working("Connecting…"); const ok = await connect(); if (!ok) return; await loadBalances(); if (!walletBals) await refresh(); return; }
        const short = shortfall();
        if (short) { say(short, "warn"); return; }
        if (!spend) { say(mode === "sell" ? `This wallet holds no ${sym} to sell.` : `This wallet has no ${pay.symbol} to spare.`, "warn"); return; }
        const i = input();
        const giving = `${fmtAmt(fromRaw(spend, i.decimals ?? 9))} ${i.symbol}`;
        working("Preparing…"); say("Building the swap with Jupiter…");
        const o = await send(order(wallet.address));
        if (!o.ok) { say(o.error, "warn"); return; }
        let signed;
        if (wallet.kind === "burner") {
          // Signed and sent in the background (burner.js), only as the swap just checked.
          working("Sending…"); say(`Sending ${giving} for ${mode === "buy" ? sym : "SOL"}…`);
          const ex = await send({ type: "burnerSwap", requestId: o.data.requestId });
          if (!ex.ok || !ex.data.ok) {
            say((ex.ok ? ex.data.error : ex.error) || "The swap failed.", "warn");
            if (ex.data?.signature) drawSmall([" ", link(`https://solscan.io/tx/${ex.data.signature}`, "View on Solscan")]);
            return;
          }
          signed = { ok: true, data: { signed: true, signature: ex.data.signature, sent: true } };
        } else {
          working(`Approve in ${wallet.name}…`);
          say(mode === "buy" ? `Approve the swap in ${wallet.name}: ${giving} for ${sym}.` : `Approve the swap in ${wallet.name}: ${giving} for SOL.`);
          signed = await walletAsk("sign", { name: wallet.name, address: wallet.address, transaction: o.data.transaction });
        }
        if (!signed.ok) { say(signed.rejected ? "Swap cancelled in the wallet. Nothing was sent." : signed.error, signed.rejected ? null : "warn"); return; }
        let sig = signed.data.signature || null;
        if (signed.data.signed && !signed.data.sent) {
          working("Sending…"); say("Sending the swap…");
          const ex = await send({ type: "executeSwap", signedTransaction: signed.data.signed, requestId: o.data.requestId });
          if (!ex.ok || !ex.data.ok) {
            say((ex.ok ? ex.data.error : ex.error) || "The swap failed.", "warn");
            if (ex.data?.signature) drawSmall([" ", link(`https://solscan.io/tx/${ex.data.signature}`, "View on Solscan")]);
            return;
          }
          sig = ex.data.signature;
        }
        const got = tokenAmount(o.data.outAmount, outDecimals());
        const dec = outDecimals();
        if (mode === "buy" && dec != null && Number(o.data.outAmount) > 0) {
          const amount = Number(o.data.outAmount) / 10 ** dec;
          const spentUsd = o.data.inUsd ?? null;
          recordBuy({ wallet: wallet.address, mint: c.address, symbol: tick, amount, spentUsd, priceUsd: spentUsd ? spentUsd / amount : null, at: Date.now(), sig });
        }
        // A wallet that sent the swap itself only says it was sent, not that it landed.
        done = !signed.data.signed ? "Sent" : mode === "buy" ? `Bought${got ? ` ≈ ${got} ${tick}` : ""}` : `Sold for${got ? ` ≈ ${got} SOL` : " SOL"}`;
        statusText = ""; statusTone = "ok";
        small.className = "small ok";
        small.replaceChildren(sig ? link(`https://solscan.io/tx/${sig}`, "View on Solscan") : "Done.");
        setTimeout(() => loadBalances(true), 4000); // balances after the swap lands
      } finally {
        busy = false; label();
      }
    }

    const el = h("section", { class: "buy" },
      h("div", { class: "trow" }, h("div", { class: "seg", role: "radiogroup", "aria-label": "Buy or sell" }, modeBtns), topRight),
      chipsRow, quoteRow, warnRow,
      h("div", { class: "go" }, btn),
      small);
    resetAmount(); drawAll();
    // Quote only when shown, so hovering cards costs no Jupiter calls.
    return {
      el,
      // A wallet connected on another card: offer its balances here too.
      show: () => {
        if (shown) return;
        shown = true;
        if (wallet) return loadBalances();
        refresh();
        restoreWallet().then((w) => { if (w && !busy) { label(); drawSmall(); loadBalances(); } });
      },
      // Solana and RugCheck answer after the card opens: decimals and new warnings.
      update: () => { if (held && held.decimals == null) held.decimals = c.onchain?.decimals ?? null; if (!busy) { drawAll(); showQuote(); } },
    };
  }
})();
