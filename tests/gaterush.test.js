const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const source = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("discovers and deduplicates Gaterush links without accepting lookalike hosts", async () => {
  const context = { URL };
  vm.runInNewContext(source("track-inspector.js"), context);
  const url = "https://gaterush.me/example?ref=abc";
  const [result] = await context.TrackInspector.inspectTracks([{ url: "https://soundcloud.com/a/b", title: "Track", soundcloudMetadata: { description: `${url} https://gaterush.me.evil.test/example`, purchase_url: url } }]);
  assert.equal(result.logs.length, 1);
  assert.equal(result.logs[0].label, "Gaterush");
  assert.equal(result.logs[0].url, url);
});

test("validates Gaterush URLs", () => {
  const context = { URL };
  vm.runInNewContext(source("droploud-download-manager.js"), context);
  const valid = context.GaterushDownloadManager.isGaterushUrl;
  assert.equal(valid("https://gaterush.me/example"), true);
  assert.equal(valid("https://www.gaterush.me/example"), true);
  assert.equal(valid("http://gaterush.me/example"), true);
  for (const url of [ "https://gaterush.me.evil.test/example", "https://gaterush.me/"]) assert.equal(valid(url), false);
});

test("fills details and comment, authorizes SoundCloud, skips Instagram, and starts download", async () => {
  let stage = 0;
  const events = [];
  class Input {
    constructor() { this.value = ""; }
    dispatchEvent(event) { events.push(event.type); }
    closest() { return null; }
    getBoundingClientRect() { return { width: 10, height: 10 }; }
  }
  const name = new Input(), email = new Input(), comment = new Input();
  const button = (label, action) => ({ textContent: label, closest: () => null, getBoundingClientRect: () => ({ width: 10, height: 10 }), getAttribute: () => null, click() { events.push(label); action?.(); } });
  const details = button("Save & continue", () => stage++);
  const connect = button("Connect SoundCloud");
  const skip = button("Skip", () => stage++);
  const download = button("Download");
  const document = { querySelectorAll(selector) {
    const map = [
      { "#nameInput": [name], "#emailInput": [email], "button.btn-theme[data-go]": [details] },
      { "button.btn-soundcloud[data-go]": [connect], "#commentInput": [comment] },
      { "button.skip[data-skip]": [skip] },
      { "button#download.ready": [download] }
    ];
    return map[stage][selector] || [];
  } };
  const browser = { runtime: { async sendMessage(message) {
    events.push(message.type);
    if (message.type === "gaterushExpectPopup") return { ok: true, token: 1 };
    if (message.type === "gaterushWaitForPopup") stage++;
    return { ok: true };
  } } };
  const context = { URL, document, browser, HTMLInputElement: Input, Event: class { constructor(type) { this.type = type; } }, location: { href: "https://gaterush.me/example" }, getComputedStyle: () => ({ visibility: "visible", display: "block" }), setTimeout, Date };
  vm.runInNewContext(source("settings.js"), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "gate-page-actions.js"), "utf8"), context);
  vm.runInNewContext(source("gaterush-download-runner.js"), context);
  const result = await context.GaterushDownloadRunner.run({ gateName: " Alice ", gateEmail: " alice@example.test ", gateComment: " Nice! " });
  assert.equal(result.phase, "clicked");
  assert.equal(name.value, "Alice"); assert.equal(email.value, "alice@example.test"); assert.equal(comment.value, "Nice!");
  assert.ok(events.indexOf("gaterushExpectPopup") < events.indexOf("Connect SoundCloud"));
  assert.ok(events.indexOf("gaterushWaitForPopup") < events.indexOf("Skip"));
  assert.ok(events.indexOf("gaterushWaitingForDownload") < events.indexOf("Download"));
});
