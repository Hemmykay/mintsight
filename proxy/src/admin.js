// Mintsight's remote settings: referral codes, which trade platforms are offered,
// feature switches and the Mintsight wallet's clipboard time, changed from the admin page (site/public/admin.html) without
// shipping a new extension version.
//
//   GET  /v1/config        anyone: { config, updatedAt, issued }
//   POST /v1/admin/config  { configText, message, signature }: only the admin wallet
//
// A save is signed in the admin's own wallet (signMessage), so there is no password or
// key on the server. The signed message names this server's host, the SHA-256 of the
// exact config text and when it was issued; a save must be under 5 minutes old and newer than the last one,
// so a signed message can't be replayed. Settings live in Workers KV (binding CONFIG).

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const KEY = "config";
const MAX_AGE_MS = 5 * 60_000;

export const DEFAULT_CONFIG = {
  referrals: { jupiterAccount: "", jupiterFeeBps: 0, gmgn: "", raydium: "", axiom: "" },
  platforms: { jupiter: true, raydium: true, gmgn: true, axiom: true },
  features: { trade: true, launches: true, bundles: true, mintsightWallet: true },
  // clipboardSeconds: how long an exported Mintsight wallet key may stay on the clipboard.
  wallet: { clipboardSeconds: 30 },
};
export const CLIPBOARD_MIN = 10, CLIPBOARD_MAX = 300;
const SECTIONS = Object.keys(DEFAULT_CONFIG);

// A saved config brought up to today's shape: settings added since are filled with their
// defaults, settings since removed (like the pump.fun platform) are dropped.
export function normalize(c) {
  const out = {};
  for (const sec of SECTIONS) {
    out[sec] = {};
    for (const [k, d] of Object.entries(DEFAULT_CONFIG[sec])) {
      const v = c?.[sec]?.[k];
      out[sec][k] = typeof v === typeof d ? v : d;
    }
  }
  return out;
}

export function base58(s) {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of s) { if (ch !== "1") break; out.unshift(0); }
  return new Uint8Array(out);
}
const isAddress = (s) => ADDR.test(s) && base58(s)?.length === 32;

// The config exactly as allowed: unknown keys refused, every field checked. Returns
// { config } or { error }.
export function validate(c) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return { error: "The config must be an object." };
  for (const k of Object.keys(c)) if (!(k in DEFAULT_CONFIG)) return { error: `Unknown section "${k}".` };
  // A section or setting added after the admin page was loaded may be missing: its default.
  c = { ...c, wallet: { ...DEFAULT_CONFIG.wallet, ...c.wallet } };
  for (const sec of ["referrals", "platforms"]) if (c[sec] && typeof c[sec] === "object" && !("axiom" in c[sec])) c = { ...c, [sec]: { ...c[sec], axiom: DEFAULT_CONFIG[sec].axiom } };
  for (const [section, fields] of Object.entries(DEFAULT_CONFIG)) {
    const v = c[section];
    if (!v || typeof v !== "object" || Array.isArray(v)) return { error: `"${section}" is missing.` };
    for (const k of Object.keys(v)) if (!(k in fields)) return { error: `Unknown setting "${section}.${k}".` };
    for (const [k, d] of Object.entries(fields)) if (typeof v[k] !== typeof d) return { error: `"${section}.${k}" must be a ${typeof d}.` };
  }
  const r = c.referrals;
  if (r.jupiterAccount && !isAddress(r.jupiterAccount)) return { error: "The Jupiter referral account isn't a Solana address." };
  if (!Number.isInteger(r.jupiterFeeBps) || (r.jupiterFeeBps !== 0 && (r.jupiterFeeBps < 50 || r.jupiterFeeBps > 255)))
    return { error: "The Jupiter fee must be 0 (off) or 50 to 255 bps." };
  if (r.jupiterFeeBps && !r.jupiterAccount) return { error: "A Jupiter fee needs a referral account." };
  if (r.gmgn && !/^[A-Za-z0-9_-]{1,32}$/.test(r.gmgn)) return { error: "The GMGN code may only have letters, digits, _ and -, up to 32." };
  if (r.raydium && !isAddress(r.raydium)) return { error: "The Raydium referral wallet isn't a Solana address." };
  if (r.axiom && !/^[A-Za-z0-9_]{1,32}$/.test(r.axiom)) return { error: "The Axiom handle may only have letters, digits and _, up to 32 (no @)." };
  const secs = c.wallet.clipboardSeconds;
  if (!Number.isInteger(secs) || secs < CLIPBOARD_MIN || secs > CLIPBOARD_MAX) return { error: `The clipboard time must be ${CLIPBOARD_MIN} to ${CLIPBOARD_MAX} seconds.` };
  return { config: { referrals: { ...r }, platforms: { ...c.platforms }, features: { ...c.features }, wallet: { clipboardSeconds: secs } } };
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromB64 = (s) => { try { return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0)); } catch { return null; } };

async function saved(env) {
  const s = await env.CONFIG.get(KEY, "json");
  return s && s.config ? { ...s, config: normalize(s.config) } : { config: DEFAULT_CONFIG, updatedAt: null, issued: null };
}

export function corsHeaders(request, env) {
  const origin = request.headers.get("origin") || "";
  const allowed = String(env.ADMIN_ORIGINS || "https://mintsight.fun,https://www.mintsight.fun").split(",").map((x) => x.trim());
  return allowed.includes(origin)
    ? { "access-control-allow-origin": origin, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type", vary: "origin" }
    : {};
}

const reply = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

export async function getConfig(request, env) {
  const cors = { ...corsHeaders(request, env), "access-control-allow-origin": "*" };
  if (!env.CONFIG) return new Response(JSON.stringify({ config: DEFAULT_CONFIG, updatedAt: null, issued: null }), { status: 200, headers: { "content-type": "application/json", "cache-control": "public, max-age=60", ...cors } });
  const s = await saved(env);
  return new Response(JSON.stringify({ config: s.config, updatedAt: s.updatedAt, issued: s.issued }), { status: 200, headers: { "content-type": "application/json", "cache-control": "public, max-age=60", ...cors } });
}

export async function postConfig(request, env, now = Date.now()) {
  const cors = corsHeaders(request, env);
  if (!env.CONFIG) return reply(503, { error: "The proxy has no settings storage yet (KV binding CONFIG)." }, cors);
  if (!env.ADMIN_WALLET || !isAddress(env.ADMIN_WALLET)) return reply(503, { error: "The proxy has no admin wallet set." }, cors);
  const text = await request.text();
  if (text.length > 8192) return reply(400, { error: "Too large." }, cors);
  let body;
  try { body = JSON.parse(text); } catch { return reply(400, { error: "Not JSON." }, cors); }
  const { configText, message, signature } = body || {};
  if (typeof configText !== "string" || typeof message !== "string" || typeof signature !== "string") return reply(400, { error: "Send configText, message and signature." }, cors);

  // The signature first: nothing else is looked at for a message the admin didn't sign.
  const sig = fromB64(signature);
  const pub = base58(env.ADMIN_WALLET);
  let good = false;
  if (sig?.length === 64) {
    try {
      const key = await crypto.subtle.importKey("raw", pub, { name: "Ed25519" }, false, ["verify"]);
      good = await crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(message));
    } catch { good = false; }
  }
  if (!good) return reply(401, { error: "The signature isn't from the Mintsight admin wallet." }, cors);

  const m = message.match(/^Mintsight admin\nAction: update config\nAPI: (\S+)\nConfig SHA-256: ([0-9a-f]{64})\nIssued: (\S+)$/);
  if (!m) return reply(401, { error: "The signed message isn't a Mintsight config update." }, cors);
  // Signed for this server only: a save signed while testing elsewhere can't be replayed here.
  if (m[1] !== new URL(request.url).host) return reply(401, { error: "The signed message is for a different server." }, cors);
  m.splice(1, 1);
  const digest = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(configText)));
  if (digest !== m[1]) return reply(401, { error: "The signed message is for a different config." }, cors);
  const issued = Date.parse(m[2]);
  if (!Number.isFinite(issued) || issued > now + 60_000 || now - issued > MAX_AGE_MS) return reply(401, { error: "The signed message is too old. Save again." }, cors);
  const prev = await saved(env);
  if (prev.issued && issued <= Date.parse(prev.issued)) return reply(401, { error: "A newer save already exists. Reload and try again." }, cors);

  let parsed;
  try { parsed = JSON.parse(configText); } catch { return reply(400, { error: "The config isn't JSON." }, cors); }
  const v = validate(parsed);
  if (v.error) return reply(400, { error: v.error }, cors);
  const record = { config: v.config, updatedAt: now, issued: new Date(issued).toISOString() };
  await env.CONFIG.put(KEY, JSON.stringify(record));
  return reply(200, { ok: true, ...record }, cors);
}
