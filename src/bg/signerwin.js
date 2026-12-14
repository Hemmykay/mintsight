// Closes Mintsight's signing window (https://mintsight.fun/sign, opened by popup.js signerTab)
// once its connect or swap is over. Only that window: the pop-up or panel keeps its ids in
// storage.session when it opens it. Chrome doesn't show tab addresses to Mintsight (it has
// no "tabs" permission), so the window is matched by id, and the message by the sending
// page's own address (sender.url, which Chrome always gives).
const SIGN_PAGE = /^https:\/\/(www\.)?mintsight\.fun\/sign(\.html)?([?#]|$)/;

export async function closeSigner(sender) {
  if (!sender?.tab || !SIGN_PAGE.test(sender.url || "")) return false;
  const { windowId, id: tabId } = sender.tab;
  const { signerWindow: saved } = await chrome.storage.session.get("signerWindow");
  if (!saved || saved.windowId !== windowId || saved.tabId !== tabId) return false;
  const w = await chrome.windows.get(windowId, { populate: true }).catch(() => null);
  // Still a small window holding only that page: the user hasn't turned it into anything else.
  if (w?.type !== "popup" || w.tabs?.length !== 1 || w.tabs[0].id !== tabId) return false;
  await chrome.windows.remove(windowId);
  await chrome.storage.session.remove("signerWindow");
  return true;
}
