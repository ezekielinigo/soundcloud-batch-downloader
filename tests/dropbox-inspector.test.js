const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("finds and deduplicates Dropbox links in SoundCloud metadata", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "track-inspector.js"), "utf8");
  const context = { URL };
  vm.runInNewContext(source, context);
  const url = "https://www.dropbox.com/scl/fi/abc/file.wav?rlkey=123&dl=0";
  const [result] = await context.TrackInspector.inspectTracks([{ url: "https://soundcloud.com/a/b", title: "Track", soundcloudMetadata: { description: `Download: ${url}`, purchase_url: url } }]);
  assert.equal(result.logs.length, 1);
  assert.equal(result.logs[0].url, url);
  assert.equal(result.logs[0].iconClass, "fa-brands fa-dropbox");
});
