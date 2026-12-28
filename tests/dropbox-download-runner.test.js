const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "..", "dropbox-download-runner.js"), "utf8");

for (const modal of [true, false]) {
  test(`clicks Download ${modal ? "and confirms the optional modal" : "without requiring a modal"}`, async () => {
    let clicked = 0;
    let confirmed = 0;
    let observer;
    const choice = { textContent: "Or continue with download only", click() { confirmed++; } };
    const button = { click() { clicked++; if (modal) observer.callback(); } };
    class MutationObserver {
      constructor(callback) { this.callback = callback; observer = this; }
      observe() {}
      disconnect() {}
    }
    const document = { documentElement: {}, querySelector: () => button, querySelectorAll: () => modal && clicked && !confirmed ? [choice] : [] };
    const context = { document, MutationObserver, location: { href: "https://www.dropbox.com/s/file" }, URL, setTimeout: () => 1, clearTimeout: () => {} };
    vm.runInNewContext(source, context);
    await context.DropboxDownloadRunner.run();
    assert.equal(clicked, 1);
    assert.equal(confirmed, modal ? 1 : 0);
  });
}
