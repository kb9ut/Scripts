import { DEFAULTS, fileName } from "./format.js";

const $ = (id) => document.getElementById(id);
const sample = { title: "サンプル動画 – ExampleTube", pageUrl: "https://www.exampletube.com/watch/1", height: 1080 };
const current = () => ({ template: $("template").value.trim() || DEFAULTS.template, stripSite: $("stripSite").checked });
const preview = () => ($("preview").textContent = fileName(current(), sample) + ".mp4");

const saved = await chrome.storage.sync.get(DEFAULTS);
$("template").value = saved.template;
$("stripSite").checked = saved.stripSite;
preview();

// Save on change, not per keystroke: storage.sync allows only ~2 writes per second.
const save = async () => {
  await chrome.storage.sync.set(current());
  $("status").textContent = "保存しました";
};
$("template").oninput = preview;
$("template").onchange = save;
$("stripSite").onchange = () => (preview(), save());
