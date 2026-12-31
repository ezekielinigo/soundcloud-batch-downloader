const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "background-v2.js"), "utf8");
const start = source.indexOf("browser.runtime.onMessage.addListener((message, sender) => {");
const end = source.indexOf("\n});", start) + "\n});".length;

test("Droploud messages return a Firefox-compatible promise with the manager response", async () => {
  assert.ok(start >= 0 && end > start);
  let listener;
  const sender = { tab: { id: 123 } };
  const context = {
    browser: { runtime: { onMessage: { addListener(fn) { listener = fn; } } } },
    gateDownloads: { onMessage(service, message, actualSender) {
      assert.equal(service, "droploud");
      assert.equal(actualSender, sender);
      return message.type === "droploudWaitForPopup" ? Promise.resolve({ ok: true, token: 42 }) : { ok: true };
    } }
  };
  vm.runInNewContext(source.slice(start, end), context);
  for (const type of ["droploudProgress", "droploudExpectPopup", "droploudPopupActing", "droploudWaitingForDownload", "droploudWaitForPopup"]) {
    const response = listener({ type }, sender);
    assert.equal(typeof response?.then, "function", `${type} must respond asynchronously`);
    assert.equal((await response).ok, true);
  }
});
