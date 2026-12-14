// mintsight.fun/admin: read the shared config, edit it, and save it with a message
// signed by the admin wallet. The page never sees a private key: the wallet signs in its own window.
'use strict';

const ADMIN = '2iLgYWV2uQPo6xxN5uEZCyqpKX8Gw3StmPJKJDooUsCL';
const DEFAULT_API = 'https://api.mintsight.fun';

const PLATFORMS = [
  ['jupiter', 'Jupiter', 'Swaps through Jupiter.'],
  ['raydium', 'Raydium', 'Swaps on Raydium pools.'],
  ['gmgn', 'GMGN', 'The "Also on GMGN" link.'],
  ['axiom', 'Axiom', 'The Axiom link. Shows only once an Axiom handle is set.'],
];
const FEATURES = [
  ['trade', 'Trade', 'Off hides buying and selling everywhere.'],
  ['launches', 'Launches', 'Off hides the Launches list.'],
  ['bundles', 'Bundles', 'Off stops bundle checks.'],
  ['mintsightWallet', 'Mintsight wallet', 'Off stops new wallets and trades with it. People can still export or remove theirs.'],
];
const LABELS = {
  'referrals.jupiterAccount': 'Jupiter referral account',
  'referrals.jupiterFeeBps': 'Jupiter fee',
  'referrals.gmgn': 'GMGN referral code',
  'referrals.raydium': 'Raydium referral wallet',
  'referrals.axiom': 'Axiom handle',
  'wallet.clipboardSeconds': 'Clipboard wipe',
};
PLATFORMS.forEach(([k, n]) => { LABELS['platforms.' + k] = n + ' (platform)'; });
FEATURES.forEach(([k, n]) => { LABELS['features.' + k] = n + ' (feature)'; });

// ---------- the API address: the real one, or a local one for testing ----------
const API = (() => {
  const want = new URLSearchParams(location.search).get('api');
  if (!want) return DEFAULT_API;
  try {
    const u = new URL(want);
    // Only local addresses: a link to some other server could show a doctored config and get it signed.
    if (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && /^https?:$/.test(u.protocol)) return u.origin;
  } catch (_) { /* fall through */ }
  return null;
})();

// The signed message names this host, so a signature only works on the server it was made for.
const API_HOST = API ? new URL(API).host : '';

// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => (a && a.length > 12 ? a.slice(0, 4) + '…' + a.slice(-4) : a);
const get = (o, path) => path.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const set = (o, path, v) => { const ks = path.split('.'); const last = ks.pop(); ks.reduce((x, k) => (x[k] ??= {}), o)[last] = v; };
const clone = (o) => JSON.parse(JSON.stringify(o));
const pct = (bps) => (bps / 100).toFixed(2).replace(/\.?0+$/, '') + '%';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(s)) return null;
  const bytes = [0];
  for (const ch of s) {
    let carry = B58.indexOf(ch);
    for (let i = 0; i < bytes.length; i++) { carry += bytes[i] * 58; bytes[i] = carry & 0xff; carry >>= 8; }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (const ch of s) { if (ch === '1') bytes.push(0); else break; }
  return bytes.reverse();
}
const isAddress = (s) => s.length >= 32 && s.length <= 44 && (b58decode(s) || []).length === 32;

async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function b64(bytes) {
  let s = '';
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s);
}
function when(ms) {
  if (!ms) return null;
  const d = new Date(ms);
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
let toastT;
function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3200);
}

// ---------- state ----------
let saved = null;     // the config as last loaded or saved
let savedAt = null;
let draft = null;     // what the form shows now
let busy = false;

// ---------- build the switch rows ----------
function switchRow(group, key, name, line) {
  const id = group + '-' + key;
  const row = document.createElement('div');
  row.className = 'row sw field';
  row.dataset.key = group + '.' + key;
  row.innerHTML = `<div class="label"><span class="t" id="${id}-l">${esc(name)}</span><p class="hint">${esc(line)}</p><p class="was"></p></div>
    <div class="swc"><span class="state" aria-hidden="true"></span><label class="switch"><input type="checkbox" role="switch" id="${id}" aria-labelledby="${id}-l"><span></span></label></div>`;
  return row;
}
PLATFORMS.forEach(([k, n, l]) => $('platforms').append(switchRow('platforms', k, n, l)));
FEATURES.forEach(([k, n, l]) => $('features').append(switchRow('features', k, n, l)));

// ---------- form <-> draft ----------
function fill(cfg) {
  $('jupiterAccount').value = cfg.referrals.jupiterAccount || '';
  const bps = Number(cfg.referrals.jupiterFeeBps) || 0;
  $('feeOn').checked = bps > 0;
  $('feeBps').value = bps > 0 ? bps : '';
  $('feeBps').disabled = bps === 0;
  $('gmgn').value = cfg.referrals.gmgn || '';
  $('raydium').value = cfg.referrals.raydium || '';
  $('axiom').value = cfg.referrals.axiom || '';
  $('clipSecs').value = cfg.wallet?.clipboardSeconds ?? 30;
  PLATFORMS.forEach(([k]) => { $('platforms-' + k).checked = !!cfg.platforms[k]; });
  FEATURES.forEach(([k]) => { $('features-' + k).checked = !!cfg.features[k]; });
}

function read() {
  const d = clone(saved); // keeps any keys this page doesn't know about
  d.referrals.jupiterAccount = $('jupiterAccount').value.trim();
  const raw = $('feeBps').value.trim();
  d.referrals.jupiterFeeBps = $('feeOn').checked ? (raw === '' ? NaN : Number(raw)) : 0;
  d.referrals.gmgn = $('gmgn').value.trim();
  d.referrals.raydium = $('raydium').value.trim();
  d.referrals.axiom = $('axiom').value.trim().replace(/^@/, '');
  const cs = $('clipSecs').value.trim();
  d.wallet = { clipboardSeconds: cs === '' ? NaN : Number(cs) };
  PLATFORMS.forEach(([k]) => { d.platforms[k] = $('platforms-' + k).checked; });
  FEATURES.forEach(([k]) => { d.features[k] = $('features-' + k).checked; });
  return d;
}

function validate(d) {
  const e = {};
  const r = d.referrals;
  if (r.jupiterAccount && !isAddress(r.jupiterAccount)) e['referrals.jupiterAccount'] = 'Not a Solana address.';
  const f = r.jupiterFeeBps;
  if (!(f === 0 || (Number.isInteger(f) && f >= 50 && f <= 255))) e['referrals.jupiterFeeBps'] = 'Use a whole number from 50 to 255.';
  else if (f > 0 && !r.jupiterAccount) e['referrals.jupiterAccount'] = 'Add the account that collects the fee, or turn the fee off.';
  if (r.gmgn && !/^[A-Za-z0-9_-]{1,32}$/.test(r.gmgn)) e['referrals.gmgn'] = 'Letters, numbers, _ and - only, up to 32.';
  if (r.raydium && !isAddress(r.raydium)) e['referrals.raydium'] = 'Not a Solana address.';
  if (r.axiom && !/^[A-Za-z0-9_]{1,32}$/.test(r.axiom)) e['referrals.axiom'] = 'Letters, numbers and _ only, up to 32.';
  const cs = d.wallet?.clipboardSeconds;
  if (!(Number.isInteger(cs) && cs >= 10 && cs <= 300)) e['wallet.clipboardSeconds'] = 'Use a whole number from 10 to 300.';
  return e;
}

const KEYS = () => [...document.querySelectorAll('.field')].map((n) => n.dataset.key);
function show(v, key) {
  if (key === 'referrals.jupiterFeeBps') return v ? `${v} bps (${pct(v)})` : 'Off';
  if (key === 'wallet.clipboardSeconds') return `${v} seconds`;
  if (typeof v === 'boolean') return v ? 'On' : 'Off';
  if (v === '' || v == null) return 'None';
  return v;
}
function changes(d) {
  return KEYS().filter((k) => get(d, k) !== get(saved, k) && !(Number.isNaN(get(d, k))));
}

function render() {
  if (!saved) return;
  draft = read();
  const errs = validate(draft);
  const ch = changes(draft);
  // a field left empty while the fee is on counts as changed and invalid
  const feeBlank = Number.isNaN(draft.referrals.jupiterFeeBps);
  document.querySelectorAll('.field').forEach((row) => {
    const k = row.dataset.key;
    const isCh = ch.includes(k) || (k === 'referrals.jupiterFeeBps' && feeBlank);
    row.classList.toggle('changed', isCh);
    row.classList.toggle('invalid', !!errs[k]);
    const err = row.querySelector('.err'); if (err) err.textContent = errs[k] || '';
    const was = row.querySelector('.was');
    if (was) {
      const v = get(saved, k);
      was.innerHTML = isCh ? `Saved: ${typeof v === 'string' && v ? `<code>${esc(v)}</code>` : esc(show(v, k))}` : '';
    }
    const st = row.querySelector('.state'); if (st) st.textContent = get(draft, k) ? 'On' : 'Off';
  });
  const bps = draft.referrals.jupiterFeeBps;
  const fp = $('feePct');
  if (!$('feeOn').checked) { fp.textContent = 'No fee'; fp.className = 'feepct off'; }
  else if (Number.isInteger(bps) && bps >= 50 && bps <= 255) { fp.textContent = `${pct(bps)} = ${bps} bps`; fp.className = 'feepct'; }
  else { fp.textContent = ''; fp.className = 'feepct'; }

  const pn = $('platNote');
  if (!draft.features.trade) { pn.hidden = false; pn.textContent = 'Trade is off, so no platform shows right now.'; }
  else if (!PLATFORMS.some(([k]) => draft.platforms[k])) { pn.hidden = false; pn.textContent = 'Every platform is off, so the Trade tab has nowhere to buy.'; }
  else pn.hidden = true;

  const n = ch.length + (feeBlank && !ch.includes('referrals.jupiterFeeBps') ? 1 : 0);
  const bad = Object.keys(errs).length;
  const c = $('count');
  c.textContent = bad ? `Fix ${bad === 1 ? 'the field' : bad + ' fields'} in red to save` : n ? `${n} change${n > 1 ? 's' : ''} not saved` : 'No changes';
  c.className = bad ? 'bad' : n ? 'has' : '';
  $('save').disabled = busy || !n || !!bad;
  $('discard').disabled = busy || !n;
}

// ---------- loading ----------
function notice(html, kind = '') {
  const n = $('notice');
  n.className = 'notice ' + kind;
  n.innerHTML = html; n.hidden = !html;
}
function savedLine() {
  $('saved').innerHTML = savedAt ? `Last saved <b>${esc(when(savedAt))}</b>` : 'Never saved: these are the defaults.';
}

async function load() {
  notice('');
  $('saved').textContent = 'Loading…';
  try {
    const res = await fetch(API + '/v1/config', { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.config) throw new Error(body.error || `The server answered ${res.status}.`);
    accept(body);
    $('form').hidden = false; $('bar').hidden = false;
  } catch (e) {
    $('saved').textContent = '';
    notice(`<span>Couldn't load the settings. ${esc(e.message && !/fetch/i.test(e.message) ? e.message : 'The Mintsight server didn\'t answer.')}</span><button class="pill-btn ghost" type="button" id="retry">Try again</button>`, 'bad');
    $('retry').onclick = load;
  }
}
function accept(body) {
  saved = body.config; savedAt = body.updatedAt || null;
  fill(saved); savedLine(); render();
}

// ---------- wallets ----------
const found = new Map(); // name -> { name, icon, connect(), sign(bytes) }
function addStandard(w) {
  if (!w || !w.features || !w.features['solana:signMessage'] || !w.features['standard:connect']) return;
  if (w.chains && !w.chains.some((c) => String(c).startsWith('solana:'))) return;
  found.set(w.name, {
    name: w.name, icon: w.icon,
    async connect() {
      const out = await w.features['standard:connect'].connect();
      const acc = (out && out.accounts && out.accounts[0]) || (w.accounts || [])[0];
      if (!acc) throw new Error('The wallet didn\'t share an account.');
      this.account = acc; return acc.address;
    },
    async sign(bytes) {
      const [r] = await w.features['solana:signMessage'].signMessage({ account: this.account, message: bytes });
      return r.signature;
    },
    async disconnect() { try { await w.features['standard:disconnect']?.disconnect(); } catch (_) { /* ignore */ } },
  });
}
window.addEventListener('wallet-standard:register-wallet', (e) => { try { e.detail({ register: (...ws) => ws.forEach(addStandard) }); } catch (_) { /* ignore */ } });
window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register: (...ws) => ws.forEach(addStandard) } }));

function legacy() {
  const out = [];
  const add = (name, p) => {
    if (!p || typeof p.signMessage !== 'function' || found.has(name)) return;
    out.push({
      name,
      async connect() { const r = await p.connect(); const pk = (r && r.publicKey) || p.publicKey; return pk.toString(); },
      async sign(bytes) { const r = await p.signMessage(bytes, 'utf8'); return r && r.signature ? r.signature : r; },
      async disconnect() { try { await p.disconnect(); } catch (_) { /* ignore */ } },
    });
  };
  add('Phantom', window.phantom && window.phantom.solana);
  add('Solflare', window.solflare);
  add('Backpack', window.backpack);
  return out;
}

let wallet = null; let address = null;
function whoBar() {
  const w = $('who');
  if (!address) { w.innerHTML = '<button class="pill-btn" id="connect" type="button">Connect wallet</button>'; $('connect').onclick = () => pick().catch(fail); return; }
  const ok = address === ADMIN;
  w.innerHTML = `<span class="addr ${ok ? 'ok' : 'no'}" title="${esc(address)}"><i></i>${esc(short(address))}<button type="button" id="disc">Disconnect</button></span>`;
  $('disc').onclick = async () => { await wallet?.disconnect?.(); wallet = null; address = null; whoBar(); };
}

function pick(quiet = false) {
  return new Promise((resolve, reject) => {
    const list = [...found.values(), ...legacy()];
    const box = $('wallets'); box.innerHTML = '';
    let chosen = false;
    $('noWallets').hidden = list.length > 0;
    list.forEach((w) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = (w.icon ? `<img src="${esc(w.icon)}" alt="">` : '') + esc(w.name);
      b.onclick = async () => {
        chosen = true;
        $('picker').close();
        try {
          address = await w.connect(); wallet = w; whoBar();
          if (address !== ADMIN && !quiet) toast('This wallet isn\'t the Mintsight admin');
          resolve(address);
        } catch (e) { reject(e); }
      };
      box.append(b);
    });
    $('picker').onclose = () => { if (!chosen) reject(Object.assign(new Error('closed'), { quiet: true })); };
    $('picker').showModal();
  });
}
function fail(e) { if (!e || e.quiet) return; toast(e.message || 'Something went wrong.'); }

// ---------- review and save ----------
function review() {
  draft = read();
  const ch = changes(draft);
  $('diff').innerHTML = ch.map((k) => {
    const a = get(saved, k); const b = get(draft, k);
    const fmt = (v) => (typeof v === 'string' && v ? `<code>${esc(v)}</code>` : esc(show(v, k)));
    return `<li><b>${esc(LABELS[k] || k)}</b><span class="from">${fmt(a)}</span> → <span class="to">${fmt(b)}</span></li>`;
  }).join('');
  $('rvApi').textContent = API_HOST;
  $('rvErr').textContent = '';
  $('rvSign').disabled = false; $('rvSign').textContent = 'Sign and save';
  $('review').showModal();
}

async function signAndSave() {
  const btn = $('rvSign'); const err = $('rvErr');
  err.textContent = '';
  busy = true; btn.disabled = true; render();
  try {
    if (address !== ADMIN) { btn.textContent = 'Connecting…'; await pick(true); }
    if (address !== ADMIN) throw new Error(`This wallet isn't the Mintsight admin. Connect ${short(ADMIN)} to save.`);
    const config = read();
    if (Object.keys(validate(config)).length) throw new Error('Some fields need fixing first.');
    const configText = JSON.stringify(config);
    const message = ['Mintsight admin', 'Action: update config', 'API: ' + API_HOST, 'Config SHA-256: ' + (await sha256hex(configText)), 'Issued: ' + new Date().toISOString()].join('\n');
    btn.textContent = 'Check your wallet…';
    const sig = await wallet.sign(new TextEncoder().encode(message));
    const bytes = sig instanceof Uint8Array ? sig : new Uint8Array(sig);
    if (bytes.length !== 64) throw new Error('The wallet returned an unexpected signature.');
    btn.textContent = 'Saving…';
    const res = await fetch(API + '/v1/admin/config', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ configText, message, signature: b64(bytes) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      const why = body.error || `The server answered ${res.status}.`;
      if (res.status === 503) throw new Error('Saving isn\'t set up on the server yet. ' + why);
      throw new Error(why);
    }
    accept(body);
    $('review').close();
    toast('Saved. The extension picks it up on its next check.');
  } catch (e) {
    if (!e.quiet) err.textContent = /reject|denied|cancel/i.test(e.message || '') ? 'You cancelled in the wallet. Nothing was saved.' : (e.message || 'Something went wrong.');
    btn.textContent = 'Try again'; btn.disabled = false;
  } finally {
    busy = false; render();
  }
}

// ---------- wire up ----------
$('form').addEventListener('input', render);
$('form').addEventListener('change', render);
$('form').addEventListener('submit', (e) => e.preventDefault());
$('feeOn').addEventListener('change', () => {
  const on = $('feeOn').checked;
  $('feeBps').disabled = !on;
  if (on && !$('feeBps').value) $('feeBps').value = get(saved, 'referrals.jupiterFeeBps') || 50;
  if (on) $('feeBps').focus();
  render();
});
$('save').onclick = review;
$('discard').onclick = () => { fill(saved); render(); };
$('rvSign').onclick = signAndSave;
$('connect').onclick = () => pick().catch(fail);
window.addEventListener('beforeunload', (e) => { if (saved && changes(read()).length) { e.preventDefault(); e.returnValue = ''; } });

if (API === null) {
  $('saved').textContent = '';
  notice('The <code>?api=</code> address must be on this computer (localhost or 127.0.0.1). Remove it to use the live settings.', 'bad');
} else {
  if (API !== DEFAULT_API) { const n = $('apiNote'); n.hidden = false; n.innerHTML = `Test mode: reading and saving at <code>${esc(API)}</code>, not the live server.`; }
  load();
}
