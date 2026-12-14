// Wiping an exported Mintsight wallet key from the clipboard: the toolbar menu copies
// it, then asks for a wipe after MS_WALLET.clipboardSeconds (built in, changeable from
// Mintsight's admin page). A service worker can't touch the clipboard, so the wait and
// the wipe happen in an offscreen page (src/offscreen/clipboard.html), closed after.
const PAGE = "src/offscreen/clipboard.html";

async function openPage() {
  const url = chrome.runtime.getURL(PAGE);
  const open = await chrome.runtime.getContexts?.({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] }).catch(() => []);
  if (open?.length) return;
  await chrome.offscreen.createDocument({ url: PAGE, reasons: ["CLIPBOARD"], justification: "Wipe an exported wallet key from the clipboard." })
    .catch((e) => { if (!/single offscreen/i.test(String(e?.message))) throw e; });
}

// Returns the seconds until the wipe, for the menu to show.
export async function wipeLater() {
  const secs = Math.min(300, Math.max(10, Number(globalThis.MS_WALLET?.clipboardSeconds) || 30));
  await openPage();
  await chrome.runtime.sendMessage({ target: "ms-clipboard", type: "wipeLater", ms: secs * 1000 });
  return { seconds: secs };
}

export async function wiped() {
  await chrome.offscreen.closeDocument().catch(() => {});
  return {};
}
