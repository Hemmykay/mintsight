// How old a token's website is: when its domain was registered (RDAP, through Mintsight's
// proxy, /v1/domain-age). A site registered days ago is a warning sign; an old one says
// little either way. Shared hosts (X, Telegram, launchpads, free site hosts) are skipped:
// their age says nothing about the token.
//
// Each domain is asked about once: a found date is kept in this browser for good (it
// doesn't change), "unknown" for an hour. Registries don't allow heavy automated use.
import { proxyFetch, proxyUrl } from "./proxy.js";

const SHARED = [
  "x.com", "twitter.com", "t.me", "telegram.me", "telegram.org", "discord.gg", "discord.com", "github.com", "github.io",
  "gitbook.io", "medium.com", "linktr.ee", "linktree.com", "youtube.com", "youtu.be", "tiktok.com", "instagram.com", "facebook.com",
  "reddit.com", "notion.site", "carrd.co", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "web.app", "firebaseapp.com",
  "herokuapp.com", "glitch.me", "wixsite.com", "squarespace.com", "webflow.io", "framer.website", "framer.ai", "godaddysites.com",
  "pump.fun", "letsbonk.fun", "bonk.fun", "moonshot.cc", "believe.app", "bags.fm", "heaven.xyz", "launchlab.raydium.io", "raydium.io",
  "meteora.ag", "jup.ag", "dexscreener.com", "birdeye.so", "solscan.io", "coingecko.com", "geckoterminal.com", "stonkfun.xyz", "boop.fun",
  "mintsight.fun",
];
// Suffixes under which people register names (example.co.uk), so the name is three labels.
const SECOND = new Set(["co.uk", "org.uk", "me.uk", "ac.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp", "co.kr", "co.in", "co.za",
  "com.br", "com.cn", "com.hk", "com.sg", "com.tr", "com.mx", "com.ar", "com.ng", "com.ph", "com.my", "com.vn", "com.tw", "co.id"]);

// The registrable domain of the token's first website, or { skip } when there's nothing to look up.
export function siteDomain(websites) {
  const urls = (Array.isArray(websites) ? websites : []).map((u) => { try { return new URL(String(u)); } catch { return null; } })
    .filter((u) => u && (u.protocol === "https:" || u.protocol === "http:"));
  if (!urls.length) return { skip: "none" };
  const host = urls[0].hostname.toLowerCase().replace(/\.$/, "");
  if (/^[\d.]+$/.test(host) || host.includes(":") || !host.includes(".")) return { skip: "shared", host };
  if (SHARED.some((d) => host === d || host.endsWith(`.${d}`))) return { skip: "shared", host };
  const labels = host.split(".");
  const n = SECOND.has(labels.slice(-2).join(".")) ? 3 : 2;
  if (labels.length < n) return { skip: "shared", host };
  return { domain: labels.slice(-n).join(".") };
}

const KEY = "siteAges";
const UNKNOWN_MS = 60 * 60_000;
const inflight = new Map();

// { status: "none" } no website; { status: "shared", host }; { status: "ok", domain, registered (ms) };
// { status: "unknown", domain } when the registry has no answer.
export async function siteAge(websites) {
  const d = siteDomain(websites);
  if (d.skip) return { status: d.skip, host: d.host || null };
  const domain = d.domain;
  const store = chrome.storage?.local;
  const all = store ? (await store.get({ [KEY]: {} }))[KEY] || {} : {};
  const hit = all[domain];
  if (hit?.registered) return { status: "ok", domain, registered: hit.registered };
  if (hit && Date.now() - hit.at < UNKNOWN_MS) return { status: "unknown", domain };
  if (!proxyUrl()) return { status: "unknown", domain };
  if (!inflight.has(domain)) {
    inflight.set(domain, (async () => {
      let registered = null;
      try {
        const res = await proxyFetch(`/domain-age/${encodeURIComponent(domain)}`);
        if (res.ok) { const b = await res.json(); const t = Date.parse(b?.registered); if (t) registered = t; }
      } catch { /* unknown */ }
      if (store) {
        const now = (await store.get({ [KEY]: {} }))[KEY] || {};
        now[domain] = { registered, at: Date.now() };
        // Keep the newest 500 domains.
        const keys = Object.keys(now);
        if (keys.length > 500) for (const k of keys.sort((a, b) => now[a].at - now[b].at).slice(0, keys.length - 500)) delete now[k];
        await store.set({ [KEY]: now });
      }
      return registered;
    })().finally(() => inflight.delete(domain)));
  }
  const registered = await inflight.get(domain);
  return registered ? { status: "ok", domain, registered } : { status: "unknown", domain };
}

// "Site registered 3 days ago" (new: under 14 days) or "Site registered Sep 2023".
export function siteAgeText(r, now = Date.now()) {
  if (!r || r.status === "none") return { level: "info", text: "No website." };
  if (r.status === "shared") return null;
  if (r.status !== "ok") return { level: "info", text: `Website ${r.domain}: registration date unknown.` };
  const days = Math.floor((now - r.registered) / 86_400_000);
  if (days < 14) return { level: "warn", text: `Website ${r.domain} was registered ${days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`}.` };
  const when = new Date(r.registered).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  return { level: "info", text: `Website ${r.domain} registered ${when}.` };
}
