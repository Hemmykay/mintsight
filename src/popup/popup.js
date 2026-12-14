// Toolbar menu: on/off switch, recently viewed tokens, quick display toggles.
const D = globalThis.MS_DEFAULTS;
const $ = (id) => document.getElementById(id);
const TOGGLES = ["highlight", "replaceAddresses", "replaceXCard"];
// verdict -> [word, seal colour]
const VERDICT = { only: ["Only one", "green"], original: ["Original", "green"], first: ["First", "green"], main: ["Most liquid", "blue"], copycat: ["Copy", "amber"], similar: ["Similar", "neutral"] };
const SEAL = { green: ["var(--green)", "#04331F"], amber: ["var(--amber)", "#4A2E00"], blue: ["var(--blue)", "#FFFFFF"], neutral: ["var(--dot)", "var(--ink2)"] };
const SVG = "http://www.w3.org/2000/svg";
let settings = { ...D };

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.flat().filter((k) => k != null));
  return n;
}
function svg(tag, attrs) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

// The small verdict seal (9 scallops, as on the card) carrying the launch rank.
function seal(text, tone, label, size = 14) {
  const R = size / 2, pts = 54;
  let d = "";
  for (let i = 0; i < pts; i++) {
    const a = (2 * Math.PI * i) / pts, r = R * 0.9 + R * 0.1 * Math.cos(9 * a);
    d += `${i ? "L" : "M"}${(R + r * Math.sin(a)).toFixed(2)} ${(R - r * Math.cos(a)).toFixed(2)}`;
  }
  const [fill, ink] = SEAL[tone] || SEAL.neutral;
  const s = svg("svg", { class: "seal", width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: "img", "aria-label": label });
  s.append(svg("path", { d: `${d}Z`, style: `fill: ${fill}` }));
  if (text) {
    const fs = size * (text.length === 1 ? 0.56 : 0.42);
    const t = svg("text", { x: R, y: (R + fs * 0.35).toFixed(1), "text-anchor": "middle", "font-weight": "800", "font-size": fs.toFixed(1), style: `fill: ${ink}; font-family: var(--f-disp)` });
    t.textContent = text;
    s.append(t);
  }
  return s;
}

function showState() {
  const on = settings.enabled !== false;
  $("enabled").checked = on;
  document.body.classList.toggle("off", !on);
  $("state").textContent = on ? "On for x.com" : "Off. X looks as usual.";
  for (const k of TOGGLES) $(k).checked = !!settings[k];
}

function tradeUrl(t) {
  return globalThis.MS_tradeLinks(settings, { mint: t.address, launchpad: t.launchpad })[0] || null;
}

function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
}

const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;

function row(t) {
  const sym = String(t.symbol || "?").replace(/^\$/, "");
  const letter = el("span", { className: "coin" }); // the greyed Mintsight eye until the logo loads
  // Same logo as on X: the token's onchain metadata image, else CoinGecko's.
  chrome.runtime.sendMessage({ type: "logo", mint: t.address, fallback: t.image }).then((r) => {
    if (!r?.ok || !r.data) return;
    letter.replaceWith(el("img", { className: "coin", src: r.data, alt: "" }));
  }, () => {});

  const [word, tone] = VERDICT[t.verdict] || ["Unclear", "neutral"];
  const rank = t.verdict === "only" || t.verdict === "original" || t.verdict === "first" ? 1 : t.rank;
  const line = t.verdict === "copycat" && t.rank && t.count ? `Copy, ${ordinal(t.rank)} of ${t.count}` : word;
  const pill = (text, title, onclick) => el("button", { type: "button", className: "pill", textContent: text, title, onclick });
  const copy = pill("Copy", t.address, async () => {
    try { await navigator.clipboard.writeText(t.address); copy.textContent = "Copied"; } catch { copy.textContent = "Couldn't copy"; }
    setTimeout(() => (copy.textContent = "Copy"), 1200);
  });
  copy.setAttribute("aria-label", `Copy the address of $${sym}`);
  const trade = tradeUrl(t);
  return el("li", {},
    el("span", { className: "badge" }, letter, seal(rank ? String(rank) : "", tone, word)),
    el("div", { className: "who" },
      el("div", { className: "sym", textContent: `$${sym}`, title: t.name || "" }),
      el("div", { className: "verdict", textContent: line })),
    el("span", { className: "ago", textContent: ago(t.at) }),
    el("div", { className: "acts" },
      copy,
      tradePill({ mint: t.address, symbol: sym, name: t.name, image: t.image }, trade)));
}

function showRecent(list) {
  const items = (Array.isArray(list) ? list : []).filter((t) => t && typeof t.address === "string");
  $("recent").replaceChildren(...items.map(row));
  $("recent").hidden = items.length === 0;
  $("empty").hidden = items.length > 0;
  $("clearRecent").hidden = items.length === 0;
}

async function load() {
  $("version").textContent = `v${chrome.runtime.getManifest?.().version || ""}`;
  settings = { ...D, ...(await chrome.storage.sync.get(D)) };
  showState();
  const { recent } = await chrome.storage.local.get({ recent: [] });
  showRecent(recent);
  showWallet();
  await globalThis.MS_remoteReady; // the admin's switches (referrals.js)
  const { popupView } = await chrome.storage.local.get({ popupView: "recent" });
  setView(popupView === "launches" ? "launches" : "recent");
  const st = await chrome.runtime.sendMessage({ type: "status" }).catch(() => null);
  $("keyBanner").hidden = !st?.ok || st.data.hasKey;
}

$("enabled").addEventListener("change", (e) => {
  settings.enabled = e.target.checked;
  showState();
  chrome.storage.sync.set({ enabled: settings.enabled });
});
for (const k of TOGGLES) {
  $(k).addEventListener("change", (e) => {
    settings[k] = e.target.checked;
    chrome.storage.sync.set({ [k]: settings[k] });
  });
}
// ---- wallet and positions --------------------------------------------------------
// Wallets (Phantom, Backpack…) only reach web pages, so connecting goes through the X tab
// that is open (content.js); its wallet window asks the user to approve. Mintsight keeps
// the wallet's name and public address in this browser only, never a key.
// The side panel shows this same page; the toolbar popup is the one listed as a popup.
const panel = !(chrome.extension?.getViews?.({ type: "popup" }) || []).includes(window);
document.body.classList.toggle("panel", panel);
const usd = (n) => (n == null || !isFinite(n) ? "—" : n >= 1000 ? `$${Math.round(n).toLocaleString("en-US")}` : `$${n.toFixed(n < 1 ? 3 : 2)}`);
const amountText = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : n >= 1 ? 2 : 6 }));
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;

function walletMsg(text, tone, action) {
  const m = $("walletMsg");
  m.hidden = !text;
  m.className = `wmsg${tone ? ` ${tone}` : ""}`;
  m.replaceChildren(text || "", action ? " " : "", action || "");
}

// Wallets reach only web pages, so the popup and panel talk to them through a web page
// where Mintsight runs: an open X tab first (the one in front if it's X, else any other,
// this window first), else Mintsight's own signing page, https://mintsight.fun/sign, in a
// small window of its own (src/content/signer.js). A tab opened before Mintsight was last
// updated has no Mintsight in it until it's refreshed; the signing window covers that too.
const X_URLS = ["https://x.com/*", "https://twitter.com/*", "https://pro.x.com/*"];
async function xTabs() {
  const [front] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  const all = await chrome.tabs.query({ url: X_URLS }).catch(() => []);
  const rank = (t) => (t.id === front?.id ? 0 : t.windowId === front?.windowId ? 1 : 2);
  return all.sort((a, b) => rank(a) - rank(b) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
}
const SIGN_URL = "https://mintsight.fun/sign";
// The signing window: the one already open, or a new one. Resolves to its tab once
// Mintsight answers in it (up to 10 seconds for the page to load), else null.
// The window Mintsight opened is remembered by its ids (storage.session), not found by its
// address: Chrome shows tab addresses only to extensions with the "tabs" permission.
async function signerTab() {
  const { signerWindow: saved } = await chrome.storage.session.get("signerWindow").catch(() => ({}));
  const open = saved ? await chrome.tabs.get(saved.tabId).catch(() => null) : null;
  let tabId = open && open.windowId === saved.windowId ? open.id : null;
  if (tabId == null) {
    // The toolbar pop-up closes when another window takes focus, so only the panel brings it forward.
    const w = await chrome.windows.create({ url: SIGN_URL, type: "popup", width: 420, height: 560, focused: panel }).catch(() => null);
    tabId = w?.tabs?.[0]?.id;
    if (tabId == null) return null;
    await chrome.storage.session.set({ signerWindow: { windowId: w.id, tabId } }).catch(() => {});
  } else if (panel) chrome.windows.update(open.windowId, { focused: true }).catch(() => {});
  for (let i = 0; i < 40; i++) {
    if (await chrome.tabs.sendMessage(tabId, { type: "signerPing" }).catch(() => null)) return tabId;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}
let lastX = { found: 0 }; // how the last try went: X tabs found, none answering
const toTab = async (msg) => {
  const tabs = await xTabs();
  lastX = { found: tabs.length, first: tabs[0]?.id ?? null };
  for (const t of tabs.slice(0, 5)) {
    const r = await chrome.tabs.sendMessage(t.id, msg).catch(() => null);
    // That X tab has the wallet but not trusted for this account: the signing window instead.
    if (r?.code === "not_connected") break;
    if (r) return r;
  }
  const tab = await signerTab();
  return tab == null ? null : chrome.tabs.sendMessage(tab, msg).catch(() => null);
};
// Neither an X tab nor the signing window answered: a button that opens X, or refreshes the one that's open.
function xTabFix(say) {
  if (lastX.found && lastX.first != null) {
    const b = el("button", { type: "button", className: "textbtn", textContent: "Refresh X" });
    b.addEventListener("click", () => { chrome.tabs.reload(lastX.first); say("Refreshing X… When it has loaded, try again."); });
    return { text: "Mintsight's signing window didn't open, and your X tab was opened before Mintsight was updated, so your wallet can't be reached there yet.", button: b };
  }
  const b = el("button", { type: "button", className: "textbtn", textContent: "Open X" });
  b.addEventListener("click", () => { chrome.tabs.create({ url: "https://x.com/home", active: false }); say("Opening X in a new tab… When it has loaded, try again."); });
  return { text: "Wallets only work on web pages, and Mintsight's signing window didn't open. An X tab works too.", button: b };
}

async function startConnect() {
  $("connect").disabled = true;
  walletMsg("Looking for wallets…");
  const r = await toTab({ type: "walletList" });
  $("connect").disabled = false;
  if (!r) {
    const fix = xTabFix((t) => walletMsg(t));
    return walletMsg(fix.text, null, fix.button);
  }
  if (!r.ok) return walletMsg(r.error || "Couldn't reach wallets on this page.", "warn");
  const list = r.data.wallets || [];
  if (!list.length) return walletMsg("No Solana wallet found in this browser. Install Phantom, Backpack or Solflare, then refresh X.", "warn");
  if (list.length === 1) return connectTo(list[0].name);
  walletMsg("");
  $("walletOff").hidden = true;
  $("walletPick").hidden = false;
  $("walletPick").replaceChildren(...list.map((w) => {
    const b = el("button", { type: "button", className: "btn quiet" }, w.icon ? el("img", { src: w.icon, alt: "" }) : null, w.name);
    b.addEventListener("click", () => connectTo(w.name));
    return b;
  }));
}

async function connectTo(name) {
  $("walletPick").hidden = true;
  $("walletOff").hidden = false;
  $("connect").disabled = true;
  walletMsg(`Approve the connection in ${name}…`);
  const r = await toTab({ type: "walletConnect", name });
  $("connect").disabled = false;
  if (!r?.ok) return walletMsg(r?.rejected ? "Connection cancelled." : r?.error || "The wallet didn't answer.", r?.rejected ? null : "warn");
  walletMsg("");
  // storage.onChanged shows the positions.
}

let shownAddress = "", posTimer = null;
let burner = { exists: false, supported: false, unlocked: false, address: null };
const hideForms = () => { for (const id of ["burnerCreate", "burnerUnlock", "burnerExport", "burnerRemove"]) $(id).hidden = true; $("exportOut").hidden = true; $("exportKey").textContent = ""; };
async function showWallet() {
  const { wallet: name, walletAddress: address, walletKind: kind } = await chrome.storage.local.get({ wallet: "", walletAddress: "", walletKind: "" });
  const st = await chrome.runtime.sendMessage({ type: "burnerStatus" }).catch(() => null);
  if (st?.ok) burner = st.data;
  const isBurner = kind === "mintsight" && burner.exists && burner.address === address;
  const on = !!(name && address) && (kind !== "mintsight" || isBurner);
  const creating = !$("burnerCreate").hidden;
  $("walletOff").hidden = on || creating;
  $("walletPick").hidden = true;
  // New Mintsight wallets can be switched off by the admin; one that exists stays usable
  // from here (export, remove), and the background refuses its trades.
  const walletOn = globalThis.MS_FLAGS?.features?.mintsightWallet !== false;
  $("burnerOffer").hidden = on || creating || !burner.supported || (!walletOn && !burner.exists);
  $("burnerNew").hidden = burner.exists;
  $("burnerUse").hidden = !burner.exists;
  $("walletOn").hidden = !on;
  $("disconnect").hidden = !on;
  $("disconnect").textContent = isBurner ? "Switch wallet" : "Disconnect";
  $("burnerBar").hidden = !isBurner;
  $("burnerLock").hidden = !burner.unlocked;
  $("burnerUnlock").hidden = !isBurner || burner.unlocked;
  $("walletTitle").textContent = on ? (isBurner ? `Mintsight wallet${burner.unlocked ? "" : " · locked"}` : name) : "Wallet";
  if (!on) { shownAddress = ""; clearInterval(posTimer); return; }
  if (shownAddress !== address) { shownAddress = address; $("total").textContent = ""; $("positions").replaceChildren(); }
  $("addr").textContent = short(address);
  $("addr").title = address;
  loadPositions(address);
  clearInterval(posTimer);
  if (panel) posTimer = setInterval(() => { if (!document.hidden) loadPositions(address); }, 30_000);
}

// Average price paid per token, from buys made in Mintsight with this wallet.
function entries(buys, address) {
  const by = new Map();
  for (const b of Array.isArray(buys) ? buys : []) {
    if (b?.wallet !== address || !(b.amount > 0) || !(b.spentUsd > 0)) continue;
    const e = by.get(b.mint) || { usd: 0, amount: 0 };
    e.usd += b.spentUsd; e.amount += b.amount;
    by.set(b.mint, e);
  }
  return new Map([...by].map(([mint, e]) => [mint, e.usd / e.amount]));
}

async function loadPositions(address) {
  const { buys } = await chrome.storage.local.get({ buys: [] });
  const entry = entries(buys, address);
  if (!$("positions").children.length) walletMsg("Loading positions…");
  const r = await chrome.runtime.sendMessage({ type: "positions", owner: address, first: [...entry.keys()] }).catch(() => null);
  if (address !== shownAddress) return;
  if (!r?.ok) return walletMsg(r?.error || "Couldn't load positions.", "warn");
  walletMsg("");
  const list = r.data;
  $("total").textContent = usd(list.reduce((s, b) => s + (b.usd || 0), 0));
  let anyGain = false;
  $("positions").replaceChildren(...list.map((b) => {
    const sym = String(b.symbol || "?").replace(/^\$/, "");
    const coin = el("span", { className: "coin" });
    chrome.runtime.sendMessage({ type: "logo", mint: b.mint, fallback: b.image }).then((x) => {
      if (x?.ok && x.data) coin.replaceWith(el("img", { className: "coin", src: x.data, alt: "" }));
    }, () => {});
    const paid = entry.get(b.mint);
    let gain = null;
    if (paid && b.priceUsd) {
      anyGain = true;
      const pct = (b.priceUsd / paid - 1) * 100;
      gain = el("span", { className: pct > 0.05 ? "up" : pct < -0.05 ? "down" : "", title: `Average entry ${usd(paid)} a token, from buys made with Mintsight` },
        `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct).toFixed(pct > -10 && pct < 10 ? 1 : 0)}%`);
    }
    // Buy more or sell, on hover: a sheet here in the side panel, the trading site in the popup.
    let acts = null;
    if (b.mint !== SOL_MINT && globalThis.MS_FLAGS?.features?.trade !== false) {
      const t = { mint: b.mint, symbol: sym, name: b.name, image: b.image };
      const pill = (text, mode) => el("button", { type: "button", className: "pill", textContent: text, title: `${text} $${sym} here`, onclick: () => openTrade(t, mode) });
      const link = !panel && tradeUrl({ address: b.mint });
      acts = panel ? el("div", { className: "acts" }, pill("Buy", "buy"), pill("Sell", "sell"))
        : link ? el("div", { className: "acts" }, el("a", { className: "pill", href: link.url, target: "_blank", rel: "noopener", textContent: "Trade", title: `Trade on ${link.name}` })) : null;
    }
    return el("li", {},
      coin,
      el("div", { className: "who" },
        el("div", { className: "sym", textContent: `$${sym}`, title: b.name || "" }),
        el("div", { className: "amt", textContent: amountText(b.amount) })),
      el("div", { className: "val" }, el("b", { textContent: usd(b.usd) }), gain),
      acts);
  }));
  $("posNote").hidden = !anyGain;
}

$("connect").addEventListener("click", startConnect);

// ---- the Mintsight wallet (src/bg/burner.js) ----------------------------------------
// Passwords are typed only here, in Mintsight's own page, and go straight to the
// background worker, which never stores them.
const ask = (msg) => chrome.runtime.sendMessage(msg).catch(() => ({ ok: false, error: "Couldn't reach Mintsight. Try again." }));
function formMsg(form, text, tone) {
  let m = form.querySelector(".wmsg");
  if (!m) { m = el("p", { className: "wmsg", role: "status" }); form.append(m); }
  m.className = `wmsg${tone ? ` ${tone}` : ""}`;
  m.textContent = text || "";
  m.hidden = !text;
}
const useBurner = (address) => chrome.storage.local.set({ wallet: "Mintsight wallet", walletAddress: address, walletKind: "mintsight" });

$("burnerNew").addEventListener("click", () => {
  hideForms(); walletMsg("");
  $("walletOff").hidden = true; $("burnerOffer").hidden = true;
  $("burnerCreate").hidden = false;
  $("newPw").focus();
});
$("burnerCancel").addEventListener("click", () => { hideForms(); $("newPw").value = $("newPw2").value = ""; showWallet(); });
$("burnerUse").addEventListener("click", () => { if (burner.address) useBurner(burner.address); });
// Why a password would be easy to guess, or "" when it looks fine. 12 characters is
// the hard minimum (burner.js); this only warns, and asks for a second click to go on.
const COMMON = ["password", "passw0rd", "qwerty", "asdf", "zxcv", "letmein", "welcome", "iloveyou", "admin", "monkey", "dragon", "football", "baseball", "sunshine", "princess", "solana", "mintsight", "phantom", "wallet", "bitcoin", "crypto", "123456", "abc123", "111111"];
function weakPassword(p) {
  if (p.length < 12) return "";
  const low = p.toLowerCase();
  if (COMMON.some((w) => low.includes(w))) return "It contains a very common word or pattern.";
  if (new Set(p).size < 6) return "It repeats the same few characters.";
  let run = 1, best = 1;
  for (let i = 1; i < p.length; i++) {
    const d = p.charCodeAt(i) - p.charCodeAt(i - 1);
    run = d === 1 || d === -1 ? run + 1 : 1; best = Math.max(best, run);
  }
  if (best >= 5) return "It has a long run like abcde or 12345.";
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length;
  if (kinds < 2 && p.length < 16) return "It uses only one kind of character.";
  return "";
}
let weakOk = "";
$("newPw").addEventListener("input", () => {
  const w = weakPassword($("newPw").value);
  $("pwWeak").hidden = !w;
  $("pwWeak").textContent = w ? `Easy to guess: ${w} Try four or more random words, or mix letters, numbers and symbols.` : "";
  weakOk = "";
});
$("burnerCreate").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = $("burnerCreate");
  if ($("newPw").value.length < 12) return formMsg(f, "Use a password of at least 12 characters.", "warn");
  if ($("newPw").value !== $("newPw2").value) return formMsg(f, "The two passwords don't match.", "warn");
  if (weakPassword($("newPw").value) && weakOk !== $("newPw").value) {
    weakOk = $("newPw").value;
    return formMsg(f, "This password is easy to guess, and anyone who gets this computer's files could try it. Choose another, or press Create wallet again to use it anyway.", "warn");
  }
  formMsg(f, "Creating your wallet…");
  const r = await ask({ type: "burnerCreate", password: $("newPw").value });
  if (!r?.ok) return formMsg(f, r?.error || "Couldn't create the wallet.", "warn");
  $("newPw").value = $("newPw2").value = ""; weakOk = ""; $("pwWeak").hidden = true;
  formMsg(f, "");
  hideForms();
  await useBurner(r.data.address);
  walletMsg("Your Mintsight wallet is ready. Copy its address to send it some SOL, and export its key to keep a backup.");
});
$("burnerUnlock").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await ask({ type: "burnerUnlock", password: $("unlockPw").value });
  $("unlockPw").value = "";
  if (!r?.ok) return formMsg($("burnerUnlock"), r?.error || "Couldn't unlock.", "warn");
  formMsg($("burnerUnlock"), "");
  showWallet();
});
$("burnerLock").addEventListener("click", async () => { await ask({ type: "burnerLock" }); hideForms(); showWallet(); });
$("depositCopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(burner.address); $("depositCopy").textContent = "Address copied"; } catch { $("depositCopy").textContent = "Couldn't copy"; }
  setTimeout(() => ($("depositCopy").textContent = "Copy address to deposit"), 1500);
});
$("burnerExportBtn").addEventListener("click", () => { const open = $("burnerExport").hidden; hideForms(); $("burnerExport").hidden = !open; if (open) $("exportPw").focus(); });
$("burnerRemoveBtn").addEventListener("click", () => { const open = $("burnerRemove").hidden; hideForms(); $("burnerRemove").hidden = !open; if (open) $("removePw").focus(); });
for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", () => hideForms());
let exportTimer = null;
$("burnerExport").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await ask({ type: "burnerExport", password: $("exportPw").value });
  $("exportPw").value = "";
  if (!r?.ok) return formMsg($("burnerExport"), r?.error || "Couldn't export.", "warn");
  formMsg($("burnerExport"), "");
  $("exportKey").textContent = r.data.secretKey;
  $("exportOut").hidden = false;
  clearTimeout(exportTimer);
  exportTimer = setTimeout(() => hideForms(), 60_000); // the key doesn't stay on screen
});
// The key is wiped from the clipboard after the admin's set time (bg/clipboard.js), even
// if this menu closes first.
$("exportCopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("exportKey").textContent); }
  catch { $("exportCopy").textContent = "Couldn't copy"; return setTimeout(() => ($("exportCopy").textContent = "Copy"), 1500); }
  const r = await ask({ type: "clipboardWipeLater" });
  $("exportCopy").textContent = "Copied";
  formMsg($("burnerExport"), r?.ok
    ? `Copied. Mintsight wipes it from your clipboard in ${r.data.seconds} seconds, so paste it into your wallet app or password manager now.`
    : "Copied. Mintsight couldn't set the clipboard wipe, so copy something else once you've pasted it.", r?.ok ? undefined : "warn");
  setTimeout(() => ($("exportCopy").textContent = "Copy"), 1500);
});
$("burnerRemove").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await ask({ type: "burnerRemove", password: $("removePw").value });
  $("removePw").value = "";
  if (!r?.ok) return formMsg($("burnerRemove"), r?.error || "Couldn't remove.", "warn");
  hideForms();
  await chrome.storage.local.set({ wallet: "", walletAddress: "", walletKind: "" });
  walletMsg("The Mintsight wallet was removed from this browser.");
});
$("disconnect").addEventListener("click", () => {
  // Forgets the wallet here and in every X tab. The wallet itself may still list x.com
  // as a trusted site: that is removed in the wallet's own settings.
  chrome.storage.local.set({ wallet: "", walletAddress: "", walletKind: "" });
});
chrome.storage.onChanged.addListener((ch, area) => {
  // Settings changed (in the settings page, here or in a tab): use them right away.
  if (area === "sync") {
    for (const [k, v] of Object.entries(ch)) if (k in D) settings[k] = v.newValue ?? D[k];
    if ((ch.buyPresetsSol || ch.sellPresetsPct) && ts.t && !ts.busy) {
      if (!buySol().includes(ts.amount)) ts.amount = buySol()[0];
      if (!sellPct().includes(ts.pct)) ts.pct = sellPct()[Math.min(1, sellPct().length - 1)];
      tsChips(); tsQuote();
    }
    if (ch.enabled || TOGGLES.some((k) => ch[k])) showState();
  }
  if (area === "local" && (ch.wallet || ch.walletAddress || ch.burner)) showWallet();
  if (area === "local" && ch.buys && shownAddress) loadPositions(shownAddress);
});

// ---- pop-up or side panel ------------------------------------------------------------
// Mintsight shows in one place at a time: the toolbar pop-up or Chrome's side panel. The
// choice is kept in storage.local "surface"; the toolbar icon opens whichever it names
// (the background applies it at start-up, see main.js). Opening one closes the other.
const POPUP_PAGE = "src/popup/popup.html";
const SURFACE = panel ? "panel" : "popup";
let windowId = null;
chrome.windows?.getCurrent().then((w) => { windowId = w.id; }, () => {});

async function useSurface(s) {
  await chrome.storage.local.set({ surface: s }).catch(() => {});
  await chrome.action?.setPopup({ popup: s === "panel" ? "" : POPUP_PAGE }).catch(() => {});
  await chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: s === "panel" }).catch(() => {});
}
// Tell the other view to close (every Mintsight page hears this; the background ignores it).
const announce = () => chrome.runtime.sendMessage({ type: "msSurfaceOpened", surface: SURFACE }).catch(() => {});
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "msSurfaceOpened" && msg.surface !== SURFACE) window.close();
});
announce();
// A panel opened from Chrome's own side panel menu still makes the panel the choice.
if (panel) chrome.storage.local.get("surface").then((o) => { if (o.surface !== "panel") useSurface("panel"); }, () => {});

const sideBtn = $("sidePanel");
if (panel) {
  sideBtn.title = sideBtn.ariaLabel = "Switch to the pop-up";
  sideBtn.querySelector("svg").innerHTML = '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M13 9h5v5M18 9l-7 7"/>';
}
sideBtn.addEventListener("click", async () => {
  if (!panel) {
    // Popup -> panel. sidePanel.open must run straight from the click, before any await.
    if (!chrome.sidePanel || windowId == null) return;
    chrome.sidePanel.open({ windowId }).then(async () => { await useSurface("panel"); window.close(); }, () => {});
    return;
  }
  // Panel -> pop-up: the icon opens the pop-up again; open it now where Chrome allows
  // (action.openPopup), then close this panel (the pop-up's own announce closes it too).
  await useSurface("popup");
  let opened = false;
  try { await chrome.action.openPopup(windowId == null ? undefined : { windowId }); opened = true; } catch { /* older Chrome, or the window isn't in front */ }
  if (!opened) walletMsg("Click the Mintsight icon in the toolbar to open the pop-up.");
  setTimeout(() => {
    if (chrome.sidePanel?.close && windowId != null) chrome.sidePanel.close({ windowId }).catch(() => window.close());
    else window.close();
  }, opened ? 0 : 1500);
});
sideBtn.hidden = !chrome.sidePanel;

// ---- live launches ------------------------------------------------------------------
// The newest tokens on Solana launchpads (CoinGecko onchain), refreshed every 30 seconds
// while the list is on screen. Same row as Recent: hover for Copy and Trade.
let view = "recent", launchTimer = null, launchSeen = 0;
const LAUNCH_EVERY = 30_000;
function setView(v) {
  // Launches can be switched off by the admin (referrals.js MS_FLAGS).
  const launchesOn = globalThis.MS_FLAGS?.features?.launches !== false;
  $("tabLaunches").parentElement.hidden = !launchesOn;
  if (!launchesOn) v = "recent";
  view = v;
  $("tabRecent").setAttribute("aria-selected", String(v === "recent"));
  $("tabLaunches").setAttribute("aria-selected", String(v === "launches"));
  $("recent").hidden = v !== "recent" || !$("recent").children.length;
  $("empty").hidden = v !== "recent" || $("recent").children.length > 0;
  $("clearRecent").hidden = v !== "recent" || !$("recent").children.length;
  $("launches").hidden = v !== "launches";
  $("launchAge").hidden = v !== "launches" || !launchSeen;
  $("launchMsg").hidden = true;
  clearInterval(launchTimer);
  if (v === "launches") {
    loadLaunches();
    launchTimer = setInterval(() => { if (!document.hidden) loadLaunches(); }, LAUNCH_EVERY);
  }
  chrome.storage.local.set({ popupView: v }).catch(() => {});
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && view === "launches" && Date.now() - launchSeen > LAUNCH_EVERY) loadLaunches(); });

function launchRow(t) {
  const sym = String(t.symbol || "?").replace(/^\$/, "");
  const coin = el("span", { className: "coin" });
  chrome.runtime.sendMessage({ type: "logo", mint: t.mint, fallback: t.image }).then((r) => {
    if (r?.ok && r.data) coin.replaceWith(el("img", { className: "coin", src: r.data, alt: "" }));
  }, () => {});
  const secs = t.createdAt ? Math.max(0, Math.round((Date.now() - t.createdAt) / 1000)) : null;
  const age = secs == null ? null : secs < 60 ? `${secs}s` : ago(t.createdAt);
  const cap = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${Math.round(n)}`);
  const bits = [
    t.launchpad,
    t.pairedWith ? `vs ${t.pairedWith}` : null, // StonkFun coins can trade against a stock token or another coin
    age,
    t.marketCap ? cap(t.marketCap) : null,
    t.buys != null ? `${t.buys} ${t.buys === 1 ? "buy" : "buys"}` : null,
    t.taxBps ? `${+(t.taxBps / 100).toFixed(2)}% tax` : null, // charged on every transfer, buys and sells included
  ].filter(Boolean);
  // CoinGecko can report a curve below 0 just after launch: shown as 0%.
  const pct = t.progress != null ? Math.max(0, Math.min(100, t.progress)) : null;
  const curve = t.graduated
    ? el("div", { className: "curve done", textContent: "Graduated" })
    : pct != null
      ? el("div", { className: "curve", title: `${pct.toFixed(0)}% of the way to leaving the launch curve` },
        `${pct.toFixed(0)}%`, el("div", { className: "bar" }, el("i", { style: `width: ${Math.max(2, pct)}%` })))
      : el("div", { className: "curve" });
  const copy = el("button", { type: "button", className: "pill", textContent: "Copy", title: t.mint });
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(t.mint); copy.textContent = "Copied"; } catch { copy.textContent = "Couldn't copy"; }
    setTimeout(() => (copy.textContent = "Copy"), 1200);
  });
  const trade = tradeUrl({ address: t.mint, launchpad: t.launchpadId });
  return el("li", {},
    coin,
    el("div", { className: "who" },
      el("div", { className: "sym", textContent: `$${sym}`, title: t.name || "" }),
      el("div", { className: "verdict", textContent: bits.join(" · ") })),
    curve,
    el("div", { className: "acts" }, copy, tradePill(t, trade)));
}

let launchBusy = false;
async function loadLaunches() {
  if (launchBusy) return;
  launchBusy = true;
  if (!$("launches").children.length) { $("launchMsg").hidden = false; $("launchMsg").className = "wmsg"; $("launchMsg").textContent = "Loading the newest launches…"; }
  const r = await chrome.runtime.sendMessage({ type: "launches" }).catch(() => null);
  launchBusy = false;
  if (view !== "launches") return;
  if (!r?.ok) {
    $("launchMsg").hidden = false; $("launchMsg").className = "wmsg warn";
    $("launchMsg").textContent = r?.code === "rate_limited" ? "CoinGecko is busy. Trying again shortly." : r?.error || "Couldn't load launches.";
    return;
  }
  // CoinGecko didn't answer: only StonkFun's launches are in the list.
  $("launchMsg").hidden = r.data.partial !== "coingecko";
  $("launchMsg").className = "wmsg";
  $("launchMsg").textContent = "CoinGecko didn't answer, so only StonkFun launches show. Trying again shortly.";
  launchSeen = r.data.at;
  $("launchAge").hidden = false;
  $("launchAge").textContent = "Live";
  $("launchAge").title = "Refreshes every 30 seconds while shown";
  // The 20 newest, plus StonkFun's (a few every 10 minutes), which pump.fun's pace would
  // otherwise push out of the list within a minute or two.
  const list = r.data.list;
  const shown = list.filter((t, i) => i < 20 || t.launchpad === "StonkFun");
  $("launches").replaceChildren(...shown.map(launchRow));
}

$("tabRecent").addEventListener("click", () => setView("recent"));
$("tabLaunches").addEventListener("click", () => setView("launches"));

$("clearRecent").addEventListener("click", () => { chrome.storage.local.set({ recent: [] }); showRecent([]); });
// In the side panel, settings open right here (with a way back); the popup opens the full page.
const openSettings = () => {
  if (panel) { location.href = "../options/options.html?in=panel"; return; }
  chrome.runtime.openOptionsPage(); window.close();
};
$("openSettings").addEventListener("click", openSettings);
$("addKey").addEventListener("click", openSettings);

// ---- trade sheet (side panel) -------------------------------------------------------
// In the side panel, Trade opens a sheet here instead of another site: Jupiter builds the
// swap (jupiter.js checks it), and the connected wallet signs it. The Mintsight wallet
// signs in the background on this click; Phantom, Backpack and the others sign in their
// own window, through the X tab (they only reach web pages). The toolbar popup closes
// when it loses focus, so it keeps linking out.
const SOL_MINT = "So11111111111111111111111111111111111111112";
const SOL_RESERVE = 10_000_000n; // 0.01 SOL left for network fees
// The amount buttons set in Mintsight's settings ("SOL amounts", "Sell amounts"), the same
// ones the trade panel on X shows.
const presets = (list, fallback, ok) => {
  const good = (Array.isArray(list) ? list : []).map(Number).filter(ok).slice(0, 3);
  return good.length ? good : fallback;
};
const buySol = () => presets(settings.buyPresetsSol, D.buyPresetsSol, (n) => n > 0 && n < 1e6).map((n) => String(n));
const sellPct = () => presets(settings.sellPresetsPct, D.sellPresetsPct, (n) => n > 0 && n <= 100);
const ts = { t: null, mode: "buy", amount: "", pct: null, decimals: null, sol: null, held: null, quote: null, seq: 0, busy: false, wallet: null };

// "Slippage Auto 0.5% · Tip Auto": what a trade allows and pays to land (trade settings).
const landText = (r, auto) => {
  const slip = Number(r?.slippageBps);
  return `Slippage ${auto ? "Auto " : ""}${Number.isFinite(slip) && slip > 0 ? `${slip / 100}%` : ""}`.trim() + ` · ${r?.tipLamports ? `Tip ${r.tipLamports / 1e9} SOL` : "Tip Auto"}`;
};
const fmtNum = (n) => n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : n >= 1 ? 2 : 6 });
const fromRaw = (raw, d) => Number(raw) / 10 ** d;
function toRaw(text, d) {
  const m = String(text || "").trim().replace(",", ".").match(/^(\d*)(?:\.(\d*))?$/);
  if (!m || (!m[1] && !m[2])) return null;
  const raw = BigInt((m[1] || "0") + (m[2] || "").slice(0, d).padEnd(d, "0"));
  return raw > 0n ? raw : null;
}
const tsMsg = (text, tone, extra) => {
  const m = $("tradeMsg");
  m.hidden = !text && !extra;
  m.className = `wmsg${tone ? ` ${tone}` : ""}`;
  m.replaceChildren(text || "", extra ? " " : "", extra || "");
};
const solscanTx = (sig) => el("a", { href: `https://solscan.io/tx/${encodeURIComponent(sig)}`, target: "_blank", rel: "noopener", textContent: "View on Solscan" });

async function tsWallet() {
  const { wallet: name, walletAddress: address, walletKind: kind } = await chrome.storage.local.get({ wallet: "", walletAddress: "", walletKind: "" });
  if (!name || !address) return null;
  if (kind === "mintsight") return burner.exists && burner.address === address ? { name: "Mintsight wallet", address, burner: true } : null;
  return { name, address, burner: false };
}

// What this trade spends, in the input token's smallest unit, or null.
function tsSpend() {
  if (ts.mode === "buy") return toRaw(ts.amount, 9);
  if (!ts.held || BigInt(ts.held) === 0n) return null;
  const raw = BigInt(ts.held);
  return ts.pct === 100 ? raw : (raw * BigInt(ts.pct)) / 100n || null;
}
function tsShort() {
  const spend = tsSpend();
  if (!ts.wallet || spend == null) return null;
  if (ts.mode === "buy" && ts.sol != null && spend > BigInt(ts.sol) - SOL_RESERVE) return "Not enough SOL (0.01 SOL stays for network fees).";
  return null;
}
const tsOrder = (taker) => ({ type: "buyOrder", mint: ts.mode === "buy" ? ts.t.mint : SOL_MINT, inputMint: ts.mode === "buy" ? SOL_MINT : ts.t.mint, amount: String(tsSpend()), ...(taker ? { taker } : {}) });

function tsChips() {
  const chips = ts.mode === "buy"
    ? [...buySol().map((a) => el("button", { type: "button", textContent: a, title: `${a} SOL`, ariaPressed: String(ts.amount === a), onclick: () => { ts.amount = a; tsChips(); tsQuote(); } })),
      el("input", { type: "text", inputMode: "decimal", placeholder: "Other", ariaLabel: "Amount of SOL", value: buySol().includes(ts.amount) ? "" : ts.amount,
        oninput: (e) => { ts.amount = e.target.value; for (const b of $("tradeChips").querySelectorAll("button")) b.setAttribute("aria-pressed", "false"); tsQuote(); } })]
    : sellPct().map((p) => el("button", { type: "button", textContent: p >= 100 ? "Max" : `${p}%`, ariaPressed: String(ts.pct === p), onclick: () => { ts.pct = p; tsChips(); tsQuote(); } }));
  $("tradeChips").replaceChildren(...chips);
}
function tsButton() {
  const go = $("tradeGo");
  const locked = ts.wallet?.burner && !burner.unlocked;
  $("tradeUnlock").hidden = !locked;
  go.hidden = !!locked;
  go.textContent = ts.busy ? ts.busy : !ts.wallet ? "Connect a wallet" : ts.mode === "buy" ? `Buy $${ts.t.sym}` : `Sell $${ts.t.sym}`;
  go.disabled = !!ts.busy || (!!ts.wallet && (tsSpend() == null || !!tsShort()));
  const fee = globalThis.MS_REFERRALS?.jupiterFeeBps;
  $("tradeNote").textContent = ts.wallet
    ? `${ts.wallet.burner ? "Your Mintsight wallet signs on this click." : `You approve every swap in ${ts.wallet.name}, on your X tab.`} Swaps by Jupiter${fee ? `, ${+(fee / 100).toFixed(2)}% fee` : ""}.`
    : "Connect a wallet above, or create a Mintsight wallet, to trade here.";
}

// A price-only quote first (no wallet needed), as on X.
async function tsQuote() {
  const mine = ++ts.seq;
  ts.quote = null; tsButton();
  const q = $("tradeQuote");
  const spend = tsSpend();
  if (spend == null) {
    q.replaceChildren(ts.mode === "sell" ? el("span", { className: "muted", textContent: ts.wallet ? `This wallet holds no $${ts.t.sym} to sell.` : "Connect a wallet to sell." }) : el("span", { className: "muted", textContent: "Enter an amount of SOL." }));
    return;
  }
  const short = tsShort();
  if (short) { q.replaceChildren(el("span", { className: "warn", textContent: short })); return; }
  q.replaceChildren(el("span", { className: "muted", textContent: "Getting a quote from Jupiter…" }));
  await new Promise((r) => setTimeout(r, 250)); // typing: wait for the last key
  if (mine !== ts.seq) return;
  const r = await ask(tsOrder());
  if (mine !== ts.seq) return;
  if (!r?.ok) { q.replaceChildren(el("span", { className: "warn", textContent: r?.error || "No quote." })); return; }
  ts.quote = r.data;
  const outDec = ts.mode === "buy" ? ts.decimals : 9;
  const got = outDec != null ? `${fmtNum(fromRaw(r.data.outAmount, outDec))} ${ts.mode === "buy" ? `$${ts.t.sym}` : "SOL"}` : null;
  const usdOut = r.data.outUsd ? usd(r.data.outUsd) : null;
  const imp = r.data.priceImpactPct;
  q.replaceChildren(
    el("span", {}, "You get ≈ ", el("b", { textContent: got || usdOut || "—" }), got && usdOut ? el("span", { className: "muted", textContent: ` (${usdOut})` }) : ""),
    imp != null ? el("span", { className: imp > 3 ? "warn" : "muted", textContent: `Impact ${imp < 0.01 ? "<0.01" : imp.toFixed(imp < 10 ? 1 : 0)}%` }) : "",
    el("span", { className: "muted", textContent: landText(r.data, !Number(settings.slippageBps)) }));
  tsButton();
}

async function tsBalances(retried = false) {
  if (!ts.wallet) { ts.sol = ts.held = null; return; }
  const t0 = ts.t;
  const r = await ask({ type: "balances", owner: ts.wallet.address, also: ts.t.mint });
  if (!r?.ok) {
    // Too many reads right now: one quiet retry a few seconds later before saying so.
    if (r?.code === "rate_limited" && !retried) {
      await new Promise((ok) => setTimeout(ok, 6000));
      if (ts.t !== t0) return;
      return tsBalances(true);
    }
    tsMsg(`Couldn't read the wallet's balances: ${r?.error || "no answer"}`, "warn");
    return;
  }
  if (retried && !ts.busy) tsMsg("");
  ts.sol = r.data.find((b) => b.mint === SOL_MINT)?.raw ?? "0";
  const mine = r.data.find((b) => b.held && b.mint === ts.t.mint);
  ts.held = mine?.raw ?? "0";
  if (mine?.decimals != null) ts.decimals = mine.decimals;
}

async function openTrade(t, mode = "buy") {
  ts.t = { mint: t.mint, sym: String(t.symbol || "?").replace(/^\$/, ""), name: t.name || "", image: t.image || null };
  Object.assign(ts, { mode: "buy", quote: null, busy: false, decimals: null, sol: null, held: null });
  // First amount by default, as on X; the middle share for selling.
  if (!buySol().includes(ts.amount)) ts.amount = buySol()[0];
  if (!sellPct().includes(ts.pct)) ts.pct = sellPct()[Math.min(1, sellPct().length - 1)];
  document.body.classList.add("trading");
  $("tradeSheet").hidden = false;
  $("tradeSym").textContent = `$${ts.t.sym}`;
  $("tradeName").textContent = ts.t.name || short(ts.t.mint);
  $("tradeCopy").title = ts.t.mint;
  const coin = el("span", { className: "coin", id: "tradeCoin" });
  $("tradeCoin").replaceWith(coin);
  chrome.runtime.sendMessage({ type: "logo", mint: ts.t.mint, fallback: ts.t.image }).then((r) => {
    if (r?.ok && r.data && $("tradeCoin") === coin) coin.replaceWith(el("img", { className: "coin", id: "tradeCoin", src: r.data, alt: "" }));
  }, () => {});
  tsMsg(""); tsMode(mode === "sell" ? "sell" : "buy");
  window.scrollTo({ top: 0, behavior: "smooth" });
  const t0 = ts.t;
  const [w, m] = await Promise.all([tsWallet(), ask({ type: "mintCheck", mint: t0.mint })]);
  if (ts.t !== t0) return;
  ts.wallet = w;
  if (m?.ok && m.data?.decimals != null) ts.decimals = m.data.decimals;
  await tsBalances();
  if (ts.t !== t0) return;
  tsChips(); tsQuote();
}
function closeTrade() {
  ts.t = null; ts.seq++;
  document.body.classList.remove("trading");
  $("tradeSheet").hidden = true;
}
function tsMode(mode) {
  ts.mode = mode;
  $("tradeBuy").setAttribute("aria-selected", String(mode === "buy"));
  $("tradeSell").setAttribute("aria-selected", String(mode === "sell"));
  tsChips(); tsQuote();
}

async function tsGo(e) {
  if (ts.busy || !ts.t) return;
  if (!ts.wallet) { closeTrade(); $("walletBox").scrollIntoView({ behavior: "smooth" }); startConnect(); return; }
  // The Mintsight wallet has no window of its own to approve in: this click is the
  // approval, so it must be the user's, not a script's.
  if (ts.wallet.burner && !e?.isTrusted) return;
  const spend = tsSpend();
  if (spend == null || tsShort()) return;
  const t0 = ts.t, mode = ts.mode, w = ts.wallet;
  const giving = mode === "buy" ? `${fmtNum(fromRaw(spend, 9))} SOL` : `${ts.decimals != null ? fmtNum(fromRaw(spend, ts.decimals)) : ""} $${t0.sym}`.trim();
  const set = (label, text) => { ts.busy = label; tsButton(); tsMsg(text); };
  try {
    set("Preparing…", "Building the swap with Jupiter…");
    const o = await ask(tsOrder(w.address));
    if (!o?.ok) return tsMsg(o?.error || "Jupiter couldn't build this swap.", "warn");
    let sig = null;
    if (w.burner) {
      set("Sending…", `Sending ${giving} for ${mode === "buy" ? `$${t0.sym}` : "SOL"}…`);
      const ex = await ask({ type: "burnerSwap", requestId: o.data.requestId });
      if (!ex?.ok || !ex.data?.ok) {
        if (ex?.code === "locked") { burner.unlocked = false; }
        return tsMsg((ex?.ok ? ex.data.error : ex?.error) || "The swap failed.", "warn", ex?.data?.signature ? solscanTx(ex.data.signature) : null);
      }
      sig = ex.data.signature;
    } else {
      set(`Approve in ${w.name}…`, `Approve the swap in ${w.name}: ${giving} for ${mode === "buy" ? `$${t0.sym}` : "SOL"}.`);
      const signed = await toTab({ type: "walletSign", address: w.address, transaction: o.data.transaction });
      if (!signed) { const fix = xTabFix((t) => tsMsg(t)); return tsMsg(fix.text, "warn", fix.button); }
      if (!signed.ok) return tsMsg(signed.rejected ? "Swap cancelled in the wallet. Nothing was sent." : signed.error || "The wallet didn't sign.", signed.rejected ? null : "warn");
      sig = signed.data.signature || null;
      if (signed.data.signed && !signed.data.sent) {
        set("Sending…", "Sending the swap…");
        const ex = await ask({ type: "executeSwap", signedTransaction: signed.data.signed, requestId: o.data.requestId });
        if (!ex?.ok || !ex.data?.ok) return tsMsg((ex?.ok ? ex.data.error : ex?.error) || "The swap failed.", "warn", ex?.data?.signature ? solscanTx(ex.data.signature) : null);
        sig = ex.data.signature;
      }
    }
    const outDec = mode === "buy" ? ts.decimals : 9;
    const got = outDec != null && Number(o.data.outAmount) > 0 ? fmtNum(fromRaw(o.data.outAmount, outDec)) : null;
    if (mode === "buy" && got) {
      // For gain and loss in the positions list, as on X.
      const amount = fromRaw(o.data.outAmount, outDec), spentUsd = o.data.inUsd ?? null;
      const { buys } = await chrome.storage.local.get({ buys: [] });
      const list = Array.isArray(buys) ? buys : [];
      list.push({ wallet: w.address, mint: t0.mint, symbol: t0.sym, amount, spentUsd, priceUsd: spentUsd ? spentUsd / amount : null, at: Date.now(), sig });
      await chrome.storage.local.set({ buys: list.slice(-300) });
    }
    tsMsg(mode === "buy" ? `Bought${got ? ` ≈ ${got} $${t0.sym}` : ""}.` : `Sold for${got ? ` ≈ ${got} SOL` : " SOL"}.`, "ok", sig ? solscanTx(sig) : null);
    setTimeout(async () => { if (ts.t === t0) { await tsBalances(); tsQuote(); } loadPositions(w.address); }, 4000);
  } finally {
    ts.busy = false;
    if (ts.t === t0) tsButton();
  }
}

$("tradeBack").addEventListener("click", closeTrade);
$("tradeBuy").addEventListener("click", () => tsMode("buy"));
$("tradeSell").addEventListener("click", () => tsMode("sell"));
$("tradeGo").addEventListener("click", tsGo);
$("tradeCopy").addEventListener("click", async () => {
  const b = $("tradeCopy");
  try { await navigator.clipboard.writeText(ts.t.mint); b.textContent = "Copied"; } catch { b.textContent = "Couldn't copy"; }
  setTimeout(() => (b.textContent = "Copy"), 1200);
});
$("tradeUnlock").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pw = $("tradePw").value;
  $("tradePw").value = "";
  tsMsg("Unlocking…");
  const r = await ask({ type: "burnerUnlock", password: pw });
  if (!r?.ok) return tsMsg(r?.error || "Couldn't unlock.", "warn");
  burner.unlocked = true;
  tsMsg(""); tsButton(); showWallet();
});
// Another wallet connected or switched while the sheet is open.
chrome.storage.onChanged.addListener(async (ch, area) => {
  if (area !== "local" || !ts.t || !(ch.wallet || ch.walletAddress || ch.walletKind)) return;
  const st = await ask({ type: "burnerStatus" });
  if (st?.ok) burner = st.data;
  ts.wallet = await tsWallet();
  await tsBalances(); tsChips(); tsQuote();
});

// The Trade pill: a sheet here in the side panel, the platform's page in the popup.
function tradePill(t, link) {
  if (panel && globalThis.MS_FLAGS?.features?.trade !== false) {
    return el("button", { type: "button", className: "pill", textContent: "Trade", title: `Buy or sell $${String(t.symbol || "").replace(/^\$/, "")} here`, onclick: () => openTrade(t) });
  }
  return link ? el("a", { className: "pill", href: link.url, target: "_blank", rel: "noopener", textContent: "Trade", title: `Trade on ${link.name}` }) : null;
}

load();
