// Wipes the clipboard a set time after an exported Mintsight wallet key was copied
// (src/bg/clipboard.js opens this page). It runs on its own, so the wipe happens even
// after the toolbar menu has closed. It can only write the clipboard, never read it.
let timer = null;
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== "ms-clipboard" || msg.type !== "wipeLater") return;
  clearTimeout(timer); // a newer copy restarts the wait
  timer = setTimeout(() => {
    const blank = (e) => { e.clipboardData.setData("text/plain", ""); e.preventDefault(); };
    document.addEventListener("copy", blank, { once: true });
    document.execCommand("copy");
    document.removeEventListener("copy", blank);
    chrome.runtime.sendMessage({ type: "clipboardWiped" }).catch(() => {});
  }, Math.max(0, Number(msg.ms) || 0));
});
