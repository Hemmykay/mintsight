// Where the app gets its data: Mintsight's proxy (api.mintsight.fun), which lets
// app.mintsight.fun call it from the browser. When the app is served from this computer
// for local testing, the same calls go through that server at /proxy.
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
  globalThis.MS_PROXY = { url: `${location.origin}/proxy`, fallback: "", plan: "pro" };
}
