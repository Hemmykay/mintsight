// Settings page. Every change saves on its own (no Save button): switches, pills and
// the trade menu right away; the key and RPC fields when you leave them.
const D = globalThis.MS_DEFAULTS;
const $ = (id) => document.getElementById(id);
const SWITCHES = ["highlight", "replaceAddresses", "replaceXCard", "walletBuy", "openTrade"];
let tradeOn = {};
let plan = "pro";
let statusTimer = null;

// Opened inside the side panel: a narrow layout and a way back to the panel. A field being
// edited saves when it loses focus, so that happens before leaving.
if (new URLSearchParams(location.search).get("in") === "panel") {
  document.body.classList.add("inpanel");
  $("backToPanel").hidden = false;
  $("backToPanel").addEventListener("click", () => {
    document.activeElement?.blur?.();
    setTimeout(() => { location.href = "../popup/popup.html"; }, 300);
  });
}

function status(el, text, ok) {
  el.textContent = text;
  el.className = `status ${ok ? "ok" : ok === false ? "bad" : ""}`;
}

// "Saved" beside the page's subtitle, then it fades back to nothing.
async function put(values) {
  const st = $("saveStatus");
  try {
    await chrome.storage.sync.set(values);
    status(st, "Saved.", true);
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => status(st, ""), 2500);
    return true;
  } catch (e) {
    status(st, `Couldn't save: ${e?.message || e}`, false);
    return false;
  }
}

const pressed = (group, match) => group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(match(b))));

// "Card opens": Fast / Normal / Slow, stored as the hover delay. A delay set by an older
// version shows as the nearest of the three.
function showSpeed(ms) {
  const opts = [...$("speed").querySelectorAll("button")].map((b) => Number(b.dataset.ms));
  const near = opts.reduce((a, b) => (Math.abs(b - ms) < Math.abs(a - ms) ? b : a));
  pressed($("speed"), (b) => Number(b.dataset.ms) === near);
}

// "Also show": one pill per trading site, ink with a check when on.
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
function renderPlatforms() {
  $("platforms").replaceChildren(...globalThis.MS_PLATFORMS.map((p) => {
    const on = p.ready && tradeOn[p.id] !== false;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "plat";
    b.disabled = !p.ready;
    b.setAttribute("aria-pressed", String(on));
    b.innerHTML = CHECK;
    b.append(p.name);
    b.title = !p.ready ? "Coming soon" : "";
    b.addEventListener("click", () => {
      const next = !(tradeOn[p.id] !== false);
      const left = globalThis.MS_PLATFORMS.filter((q) => q.ready && q.id !== p.id && tradeOn[q.id] !== false);
      if (!next && !left.length) return status($("saveStatus"), "Keep at least one site on.", false);
      tradeOn[p.id] = next;
      renderPlatforms();
      fillDefault();
      put({ tradeOn, tradeDefault: $("tradeDefault").value || "jupiter" });
    });
    return b;
  }));
}

function fillDefault(current = $("tradeDefault").value) {
  const sel = $("tradeDefault");
  sel.replaceChildren(...globalThis.MS_PLATFORMS.filter((p) => p.ready && tradeOn[p.id] !== false).map((p) => new Option(p.name, p.id)));
  if ([...sel.options].some((o) => o.value === current)) sel.value = current;
}

// The amount buttons: three per kind. A field that isn't a positive number (or is over the
// limit) is marked and not saved; the others save when you leave them.
function renderAmounts(s) {
  for (const box of document.querySelectorAll(".amts")) {
    const key = box.dataset.key, max = Number(box.dataset.max);
    const list = Array.isArray(s[key]) && s[key].length === 3 ? s[key] : D[key];
    const fields = list.map((n, i) => {
      const f = document.createElement("input");
      Object.assign(f, { className: "field amt", type: "text", inputMode: "decimal", value: String(n), maxLength: 12 });
      f.setAttribute("aria-label", `Button ${i + 1}`);
      return f;
    });
    const read = (f) => { const v = f.value.trim().replace(/^\$|%$/g, "").replace(",", "."); const n = Number(v); return v && Number.isFinite(n) && n > 0 && n <= max ? n : null; };
    const save = () => {
      const nums = fields.map(read);
      fields.forEach((f, i) => f.classList.toggle("bad", nums[i] == null));
      if (nums.some((n) => n == null)) return;
      put({ [key]: nums.sort((a, b) => a - b) }).then(() => fields.forEach((f, i) => { f.value = String(nums[i]); }));
    };
    for (const f of fields) f.addEventListener("change", save);
    const wrap = (f) => {
      if (!box.dataset.prefix && !box.dataset.suffix) return f;
      const span = document.createElement("span");
      span.className = "unit";
      span.dataset.prefix = box.dataset.prefix || "";
      span.dataset.suffix = box.dataset.suffix || "";
      span.append(f);
      return span;
    };
    box.replaceChildren(...fields.map(wrap));
  }
}

// Slippage and the Jito tip: Auto (0, Jupiter works it out for each trade and lands it), or
// Custom with a value. The limits are in src/shared/appsync.js, shared with the web app.
const FEES = [
  { key: "slippageBps", mode: "slipMode", box: "slipBox", field: "slipPct", help: "slipHelp", first: 100,
    show: (v) => String(v / 100), read: (t) => { const n = Number(String(t).trim().replace(",", ".").replace(/%$/, "")); return Number.isFinite(n) ? Math.round(n * 100) : NaN; },
    auto: "Auto: Jupiter works out the slippage for each trade, enough to land it without giving away more than needed.",
    custom: (v) => `The most the price may move against you before the trade is cancelled: ${v / 100}%. Up to 50%.` },
  { key: "jitoTipSol", mode: "tipMode", box: "tipBox", field: "tipSol", help: "tipHelp", first: 0.001,
    show: (v) => String(v), read: (t) => String(t).trim().replace(",", ".").replace(/\s*sol$/i, ""),
    auto: "Auto: Jupiter sets the priority fee and sends the trade through its own landing service.",
    custom: (v) => `Paid on every trade, on top of the network fee, so validators include it sooner: ${v} SOL. Up to 0.1 SOL.` },
];
function renderFees(s) {
  const S = globalThis.MS_APPSYNC;
  for (const f of FEES) {
    const box = $(f.box), field = $(f.field), help = $(f.help);
    let value = S.clean(f.key, s[f.key]) || 0;
    const draw = (custom) => {
      pressed($(f.mode), (b) => (b.dataset.mode === "custom") === custom);
      box.hidden = !custom;
      help.textContent = custom ? f.custom(value || f.first) : f.auto;
    };
    const save = async (v) => { if (await put({ [f.key]: v })) { value = v; } };
    draw(value > 0);
    field.value = value ? f.show(value) : f.show(f.first);
    $(f.mode).onclick = (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const custom = b.dataset.mode === "custom";
      if (custom) { const v = S.clean(f.key, f.read(field.value)) || f.first; field.value = f.show(v); save(v).then(() => draw(true)); field.focus(); }
      else { save(0).then(() => draw(false)); }
    };
    field.onchange = () => {
      const v = S.clean(f.key, f.read(field.value));
      field.classList.toggle("bad", !v);
      if (v) save(v).then(() => { field.value = f.show(v); draw(true); });
    };
  }
}

async function load() {
  const s = await chrome.storage.sync.get(D);
  for (const k of SWITCHES) $(k).checked = k === "walletBuy" ? s.walletBuy !== false : !!s[k];
  linkSwitches();
  showSpeed(Number(s.hoverDelay) || D.hoverDelay);
  $("cgApiKey").value = s.cgApiKey;
  plan = s.cgPlan === "demo" ? "demo" : "pro";
  pressed($("plan"), (b) => b.dataset.plan === plan);
  $("rpcUrl").value = s.rpcUrl === D.rpcUrl ? "" : s.rpcUrl;
  tradeOn = { ...D.tradeOn, ...s.tradeOn };
  renderPlatforms();
  renderAmounts(s);
  renderFees(s);
  fillDefault(s.tradeDefault);
  if (s.cgApiKey || s.rpcUrl !== D.rpcUrl) $("advanced").open = true;
}

// The RPC field: empty means the default. A custom RPC needs permission to reach its
// host; Chrome only asks inside a click, so leaving the field can only save it when
// that permission is already there. Test (a click) asks for it.
async function saveRpc({ ask } = {}) {
  const field = $("rpcUrl"), st = $("keyStatus");
  const rpcUrl = field.value.trim() || D.rpcUrl;
  field.classList.remove("bad");
  let rpc;
  try { rpc = new URL(rpcUrl); } catch { field.classList.add("bad"); status(st, "The RPC address isn't valid.", false); return false; }
  if (rpc.protocol !== "https:") { field.classList.add("bad"); status(st, "The RPC address must start with https://.", false); return false; }
  const origin = `${rpc.origin}/*`;
  if (rpcUrl !== D.rpcUrl && !(await chrome.permissions.contains({ origins: [origin] }))) {
    if (!ask) { status(st, `Press Test to let Mintsight reach ${rpc.host}.`); return false; }
    const granted = await chrome.permissions.request({ origins: [origin] }).catch(() => false);
    if (!granted) { field.classList.add("bad"); status(st, `Mintsight needs permission to reach ${rpc.host} to use it as the RPC.`, false); return false; }
  }
  return put({ rpcUrl });
}

async function testKey() {
  const st = $("keyStatus"), btn = $("testKey");
  btn.disabled = true;
  status(st, "Testing…");
  try {
    await put({ cgApiKey: $("cgApiKey").value.trim(), cgPlan: plan });
    if (!(await saveRpc({ ask: true }))) return;
    const r = await chrome.runtime.sendMessage({ type: "testKey" }).catch((e) => ({ ok: false, error: String(e) }));
    if (r?.ok && r.data.ok) status(st, `Connected. SOL is $${r.data.priceUsd.toFixed(2)} on CoinGecko.`, true);
    else status(st, r?.error || "CoinGecko didn't answer.", false);
  } finally {
    btn.disabled = false;
  }
}

for (const k of SWITCHES) $(k).addEventListener("change", (e) => { put({ [k]: e.target.checked }); linkSwitches(); });
// The trade panel buys with the wallet, so opening it right away needs "Buy from the card".
function linkSwitches() {
  const off = !$("walletBuy").checked;
  $("openTrade").disabled = off;
  $("openTrade").closest(".srow").classList.toggle("off", off);
}
$("speed").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  pressed($("speed"), (x) => x === b);
  put({ hoverDelay: Number(b.dataset.ms) });
});
$("plan").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  plan = b.dataset.plan;
  pressed($("plan"), (x) => x === b);
  put({ cgPlan: plan });
});
$("tradeDefault").addEventListener("change", (e) => put({ tradeDefault: e.target.value }));
$("cgApiKey").addEventListener("change", (e) => put({ cgApiKey: e.target.value.trim() }));
$("rpcUrl").addEventListener("change", () => saveRpc());
$("testKey").addEventListener("click", testKey);
load();
