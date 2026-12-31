const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");

test("discovers HTTP gate and Dropbox links without upgrading their scheme", async () => {
  const context = { URL };
  vm.runInNewContext(read("track-inspector.js"), context);
  const urls = ["http://hypeddit.com/artist/track", "http://droploud.com/gate/abc", "http://gaterush.me/abc", "http://www.dropbox.com/s/file"];
  const [result] = await context.TrackInspector.inspectTracks([{ url: "https://soundcloud.com/a/b", title: "Track", soundcloudMetadata: { description: urls.join(" ") } }]);
  assert.deepEqual(Array.from(result.logs, (log) => log.url).sort(), urls.sort());
});

test("shared manager dispatches events and supplies the same deadlines to adapters", () => {
  const calls = [];
  const adapter = (name) => ({ create(_browser, options) { calls.push([name, options]); return { onTabCreated(tab) { calls.push([name, tab.id]); }, start(message) { return message; }, startDropbox(message) { return message; }, onSpotifyCallback() {} }; } });
  const context = { HypedditDownloadManager: adapter("hypeddit"), DroploudDownloadManager: adapter("droploud"), GaterushDownloadManager: adapter("gaterush") };
  context.setTimeout = setTimeout; context.clearTimeout = clearTimeout;
  vm.runInNewContext(read("gate-run-lifecycle.js"), context);
  vm.runInNewContext(read("gate-download-manager.js"), context);
  const manager = context.GateDownloadManager.create({});
  assert.equal(calls[0][1].timeoutMs, 30000);
  assert.equal(calls[1][1].deadlineTimeoutMs, 30000);
  assert.ok(calls.slice(0, 3).every((entry) => entry[1].popupOpenTimeoutMs === 5000));
  manager.onTabCreated({ id: 7 });
  assert.equal(calls.filter((entry) => entry[1] === 7).length, 3);
});
