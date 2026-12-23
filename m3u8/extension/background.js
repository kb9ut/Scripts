const HOST = "com.m3u82mp4.host";
const KEEP = ["referer", "cookie", "user-agent", "origin", "authorization"];
const TYPES = ["xmlhttprequest", "media", "other"];
const pendingHeaders = new Map(); // requestId -> headers we may forward to ffmpeg

// Serialize storage writes: master + audio + video playlists often arrive at once.
let queue = Promise.resolve();
const enqueue = (fn) => (queue = queue.then(fn).catch(console.error));

chrome.webRequest.onBeforeSendHeaders.addListener(
  (d) => {
    if (d.tabId < 0) return;
    const h = {};
    for (const { name, value } of d.requestHeaders) {
      if (KEEP.includes(name.toLowerCase())) h[name] = value;
    }
    pendingHeaders.set(d.requestId, h);
  },
  { urls: ["<all_urls>"], types: TYPES },
  ["requestHeaders", "extraHeaders"] // extraHeaders is required to see Cookie/Referer
);

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    const headers = pendingHeaders.get(d.requestId) || {};
    pendingHeaders.delete(d.requestId);
    if (d.tabId < 0) return;
    const type = d.responseHeaders.find((h) => h.name.toLowerCase() === "content-type")?.value || "";
    if (!/\.m3u8(\?|$)/i.test(d.url) && !/mpegurl/i.test(type)) return;
    enqueue(async () => {
      const key = "tab" + d.tabId;
      const { [key]: list = [] } = await chrome.storage.session.get(key);
      if (list.some((e) => e.url === d.url)) return; // live playlists refresh constantly
      list.push({ url: d.url, headers });
      await chrome.storage.session.set({ [key]: list });
      await chrome.action.setBadgeText({ tabId: d.tabId, text: String(list.length) });
    });
  },
  { urls: ["<all_urls>"], types: TYPES },
  ["responseHeaders"]
);

chrome.webRequest.onErrorOccurred.addListener((d) => pendingHeaders.delete(d.requestId), {
  urls: ["<all_urls>"],
  types: TYPES,
});

// A new page load in the tab starts a fresh list.
chrome.webRequest.onBeforeRequest.addListener(
  (d) => enqueue(() => chrome.storage.session.remove("tab" + d.tabId)),
  { urls: ["<all_urls>"], types: ["main_frame"] }
);
chrome.tabs.onRemoved.addListener((tabId) => enqueue(() => chrome.storage.session.remove("tab" + tabId)));

// Downloads go through here, not the popup: the save dialog steals focus and closes the popup,
// which would kill a host started from it. An open native port keeps this worker alive.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.action !== "download") return;
  const port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(() => port.disconnect()); // host reports to the user via macOS notifications
  port.onDisconnect.addListener(() => chrome.runtime.lastError && console.error(chrome.runtime.lastError.message));
  port.postMessage(msg);
});
