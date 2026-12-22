import { DEFAULTS, fileName, fmtBytes, fmtTime } from "./format.js";

const HOST = "com.m3u82mp4.host";
const box = document.getElementById("list");
const el = (tag, cls, text = "") => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const show = (cls, text) => box.replaceChildren(el("p", cls, text));

document.getElementById("ver").textContent = "v" + chrome.runtime.getManifest().version;
document.getElementById("opts").onclick = () => chrome.runtime.openOptionsPage();

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const settings = await chrome.storage.sync.get(DEFAULTS);
const key = "tab" + tab.id;
const { [key]: list = [] } = await chrome.storage.session.get(key);
const nameFor = (height) => fileName(settings, { title: tab.title, pageUrl: tab.url, height });

if (!list.length) {
  show("msg", "m3u8 はまだ検知されていません。動画を再生してから開いてください。");
} else {
  show("msg", "動画の情報を取得中…");
  try {
    const res = await chrome.runtime.sendNativeMessage(HOST, { action: "probe", items: list });
    if (res.error) throw new Error(res.error);
    const headersOf = Object.fromEntries(list.map((e) => [e.url, e.headers]));
    box.replaceChildren(...res.entries.map((e) => render({ ...e, headers: headersOf[e.url] })));
    box.querySelector("button")?.focus(); // Enter = best quality
  } catch (err) {
    show("err", /native messaging host/i.test(err.message)
      ? "ローカルのヘルパーが見つかりません。install.sh を実行してください。\n" + err.message
      : err.message);
  }
}

function render(e) {
  const item = el("div", "item");
  if (e.error) {
    item.append(el("div", "name", new URL(e.url).pathname.split("/").pop()), el("div", "err", e.error));
    return item;
  }
  const best = e.variants[0];
  const meta = ["MP4" + (best.codecs ? `（${best.codecs}）` : ""),
    best.live ? "ライブ配信" : best.duration ? fmtTime(best.duration) : ""];
  item.append(el("div", "name", nameFor(best.height) + ".mp4"), el("div", "meta", meta.filter(Boolean).join(" · ")));
  e.variants.forEach((v, i) => {
    const quality = v.height ? v.height + "p" : v.bandwidth ? (v.bandwidth / 1e6).toFixed(1) + " Mbps" : "元の画質";
    const size = v.live ? "" : v.bytes ? "約 " + fmtBytes(v.bytes) : "サイズ不明";
    const b = el("button", i ? "alt" : "main", (i ? "" : "⬇ ") + [quality, size].filter(Boolean).join(" · "));
    b.onclick = () => {
      chrome.runtime.sendMessage({ action: "download", url: e.url, headers: e.headers, index: v.index, title: nameFor(v.height) });
      show("msg", "保存ダイアログを確認してください。完了は通知でお知らせします。");
    };
    item.append(b);
  });
  return item;
}
