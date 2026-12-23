// Run: node tests/test_format.mjs
import assert from "node:assert/strict";
import { DEFAULTS, cleanTitle, fileName, fmtBytes, fmtTime } from "../extension/format.js";

// trailing site name is removed only when it matches the page's domain
assert.equal(cleanTitle("sample_video_06 – ExampleTube", "exampletube"), "sample_video_06");
assert.equal(cleanTitle("a - part 2 | Example News", "example-news"), "a - part 2");
assert.equal(cleanTitle("Movie - Director's Cut", "exampletube"), "Movie - Director's Cut");
assert.equal(cleanTitle("動画 – ニコニコ", "nicovideo"), "動画 – ニコニコ");
assert.equal(cleanTitle("x – ExampleTube", ""), "x – ExampleTube"); // unknown site: keep

const page = { title: "sample_video_06 – ExampleTube", pageUrl: "https://www.exampletube.com/watch/1", height: 720,
  date: new Date(2026, 10, 29, 23, 30) };
assert.equal(fileName(DEFAULTS, page), "sample_video_06");
assert.equal(fileName({ template: "{title} {quality} [{site}] {date}", stripSite: false }, page),
  "sample_video_06 – ExampleTube 720p [exampletube] 2026-11-29"); // local date, not UTC
assert.equal(fileName({ template: "{title} {quality}", stripSite: true }, { ...page, height: null }), "sample_video_06");
assert.equal(fileName({ template: "{nope}", stripSite: true }, page), "{nope}");

assert.equal(fmtBytes(260596546), "260.6 MB");
assert.equal(fmtBytes(2790000000), "2.79 GB");
assert.equal(fmtTime(900.5), "15:01");
assert.equal(fmtTime(3725), "1:02:05");
assert.equal(fmtTime(59), "0:59");
console.log("ok");
