// The web app runs the extension's own data code (src/bg, copied in by build.mjs). That
// code keeps a few things in chrome.storage; on the web there is no extension, so this
// gives it the same calls backed by the page:
//   sync    the extension's settings: the trade settings (settings.js, kept in localStorage
//           and shared with the extension), else the defaults (Mintsight's proxy, no own keys)
//   local   localStorage (the install id the proxy shares its allowance by)
//   session memory only (swaps waiting for the wallet's signature; gone on reload)
// Loaded as a classic script before anything else.
(() => {
  const mem = new Map();
  const pick = (read, d) => {
    if (d == null) return read(null);
    if (typeof d === "string") d = [d];
    const keys = Array.isArray(d) ? d : Object.keys(d);
    const out = Array.isArray(d) ? {} : { ...d };
    for (const k of keys) { const v = read(k); if (v !== undefined) out[k] = v; }
    return out;
  };
  const LS = "mintsight:";
  const local = {
    async get(d) {
      return pick((k) => {
        if (k == null) return Object.fromEntries(Object.keys(localStorage).filter((x) => x.startsWith(LS)).map((x) => [x.slice(LS.length), JSON.parse(localStorage[x])]));
        const v = localStorage.getItem(LS + k);
        return v == null ? undefined : JSON.parse(v);
      }, d);
    },
    async set(o) { for (const [k, v] of Object.entries(o)) localStorage.setItem(LS + k, JSON.stringify(v)); },
    async remove(keys) { for (const k of [].concat(keys)) localStorage.removeItem(LS + k); },
  };
  const session = {
    async get(d) { return pick((k) => (k == null ? Object.fromEntries(mem) : mem.get(k)), d); },
    async set(o) { for (const [k, v] of Object.entries(o)) mem.set(k, v); },
    async remove(keys) { for (const k of [].concat(keys)) mem.delete(k); },
  };
  globalThis.chrome = {
    storage: {
      sync: {
        get: async (d) => {
          let saved = {};
          try { saved = JSON.parse(localStorage.getItem("mintsight:settings") || "{}") || {}; } catch {}
          const S = globalThis.MS_APPSYNC;
          return pick((k) => (k != null && S?.KEYS.includes(k) ? S.clean(k, saved[k]) ?? undefined : undefined), d);
        },
        set: async () => {},
      },
      local,
      session,
      onChanged: { addListener() {} },
    },
    // Token metadata hosts: the browser's own rules (CORS) decide on the web.
    permissions: { contains: async () => true },
    runtime: {},
  };
})();
