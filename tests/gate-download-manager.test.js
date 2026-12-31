const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const flush = async () => { await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)); };

function harness(options = {}) {
  const tabs = new Map(), created = [], removed = [], messages = [], injections = [];
  let manager;
  let nextId = 1;
  const browser = {
    runtime: { async sendMessage(message) { messages.push(message); } },
    storage: { local: { async get() { return { settings: {} }; } } },
    windows: { async get(id) { return { type: id === 10 ? "popup" : "normal" }; } },
    tabs: {
      async create({ url, active }) {
        const tab = { id: nextId++, url, active, status: "loading" };
        tabs.set(tab.id, tab); created.push({ ...tab }); return { ...tab };
      },
      async get(id) { if (!tabs.has(id)) throw new Error("missing tab"); return { ...tabs.get(id) }; },
      async update() {},
      async remove(id) { removed.push(id); tabs.delete(id); manager.onTabRemoved(id); }
    },
    scripting: { async executeScript(options) {
      injections.push(options);
      if (options.files) return [];
      if (options.target.allFrames) {
        const [kind, token, , prefix] = options.args;
        const claimed = manager.onMessage(prefix, { type: `${prefix}PopupActing`, kind, token }, { tab: { id: options.target.tabId } });
        return [{ frameId: 0, result: claimed.ok ? "clicked" : null }];
      }
      const tab = tabs.get(options.target.tabId);
      if (/hypeddit\.com/.test(tab.url)) return [{ frameId: 0, result: { phase: "clicked" } }];
      // The page runner stays pending while these tests simulate its messages.
      return new Promise(() => {});
    } }
  };
  const context = { URL, setTimeout, clearTimeout };
  for (const file of ["settings.js", "gate-run-lifecycle.js", "hypeddit-download-manager.js", "droploud-download-manager.js", "gate-download-manager.js"]) vm.runInNewContext(read(file), context);
  manager = context.GateDownloadManager.create(browser, { deadlineTimeoutMs: options.deadlineTimeoutMs ?? 1000, popupOpenTimeoutMs: options.popupOpenTimeoutMs ?? 100 });
  async function load(tab) {
    const current = tabs.get(tab.id); current.status = "complete";
    manager.onTabUpdated(tab.id, { status: "complete" }, { ...current });
    await flush();
  }
  const send = (service, tabId, type, extra = {}) => manager.onMessage(service, { type: `${service}${type}`, ...extra }, { tab: { id: tabId } });
  return { manager, browser, tabs, created, removed, messages, injections, load, send };
}

test("serializes services, keeps downloads associated with their runs, and preserves Hypeddit destination completion", async () => {
  const h = harness();
  const gate = "https://gaterush.me/example", hype = "https://hypeddit.com/artist/track", drop = "https://droploud.com/gate/example";
  assert.equal((await h.manager.start("gaterush", { runId: "one", url: gate })).started, true);
  assert.equal((await h.manager.start("hypeddit", { runId: "two", url: hype })).queued, true);
  assert.equal((await h.manager.start("droploud", { runId: "three", url: drop })).queued, true);
  assert.equal((await h.manager.start("droploud", { runId: "one", url: drop })).duplicate, true);
  await flush();
  assert.deepEqual(h.created.map((tab) => tab.url), [gate]);
  await h.load(h.created[0]);
  h.send("gaterush", h.created[0].id, "WaitingForDownload");
  h.manager.onDownloadCreated({ id: 101, referrer: gate, filename: "first.wav", state: "in_progress" });
  await flush();
  assert.equal((await h.manager.start("droploud", { runId: "one", url: drop })).duplicate, true);
  assert.deepEqual(h.created.map((tab) => tab.url), [gate, hype]);
  await h.load(h.created[1]);
  const hypedditTab = h.created[1];
  h.manager.onDownloadChanged({ id: 101, state: { current: "complete" } });
  const destination = "https://example.test/destination";
  h.tabs.get(hypedditTab.id).url = destination;
  h.manager.onTabUpdated(hypedditTab.id, { url: destination }, { ...h.tabs.get(hypedditTab.id) });
  h.manager.onTabUpdated(hypedditTab.id, { status: "complete" }, { ...h.tabs.get(hypedditTab.id) });
  await flush();
  assert.ok(h.messages.some((m) => m.runId === "one" && m.state === "finished" && m.message === "first.wav"));
  assert.ok(h.messages.some((m) => m.runId === "two" && m.state === "finished" && m.message === destination));
  assert.equal(h.removed.includes(hypedditTab.id), false);
  assert.deepEqual(h.created.map((tab) => tab.url), [gate, hype, drop]);
  await h.load(h.created[2]);
  h.send("droploud", h.created[2].id, "WaitingForDownload");
  h.manager.onDownloadCreated({ id: 102, referrer: drop, state: "in_progress" });
  await flush();
  h.manager.onDownloadChanged({ id: 102, state: { current: "interrupted" }, error: { current: "NETWORK_FAILED" } });
  await flush();
  assert.ok(h.messages.some((m) => m.runId === "three" && m.state === "failed" && m.message === "NETWORK_FAILED"));
  assert.ok(h.injections.some((entry) => entry.files?.includes("gate-page-actions.js")));
});

test("associates an openerless SoundCloud popup only with the active gate", async () => {
  const h = harness();
  await h.manager.start("gaterush", { runId: "gate", url: "https://gaterush.me/example" });
  await h.manager.start("droploud", { runId: "next", url: "https://droploud.com/gate/example" });
  await flush();
  const root = h.created[0]; await h.load(root);
  const expected = h.send("gaterush", root.id, "ExpectPopup", { kind: "connect" });
  const unrelated = { id: 90, url: "https://soundcloud.com/connect", windowId: 20 };
  h.tabs.set(unrelated.id, unrelated); h.manager.onTabCreated(unrelated);
  await flush();
  assert.equal(h.send("droploud", unrelated.id, "PopupActing", { kind: "connect", token: expected.token }).ok, false);
  const popup = { id: 91, url: "https://soundcloud.com/connect", windowId: 10 };
  h.tabs.set(popup.id, popup); h.manager.onTabCreated(popup);
  await flush();
  h.tabs.delete(popup.id); h.manager.onTabRemoved(popup.id);
  assert.equal((await h.send("gaterush", root.id, "WaitForPopup", { token: expected.token })).ok, true);
  assert.equal(h.removed.includes(unrelated.id), false);
  h.send("gaterush", root.id, "WaitingForDownload");
  h.manager.onDownloadCreated({ id: 103, referrer: "https://gaterush.me/example", state: "complete" });
  await flush();
  assert.equal(h.created.length, 2);
  h.tabs.delete(h.created[1].id); h.manager.onTabRemoved(h.created[1].id);
  await flush();
});

test("a popup timeout fails its run and advances the shared queue", async () => {
  const h = harness({ popupOpenTimeoutMs: 20 });
  await h.manager.start("gaterush", { runId: "gate", url: "http://gaterush.me/example" });
  await h.manager.start("hypeddit", { runId: "next", url: "http://hypeddit.com/artist/track" });
  await flush();
  const root = h.created[0]; await h.load(root);
  const expected = h.send("gaterush", root.id, "ExpectPopup", { kind: "connect" });
  const waiting = h.send("gaterush", root.id, "WaitForPopup", { token: expected.token });
  assert.equal((await waiting).ok, false);
  await flush();
  assert.ok(h.messages.some((m) => m.runId === "gate" && m.state === "failed" && /window didn’t open/.test(m.message)));
  assert.equal(h.created[1].url, "http://hypeddit.com/artist/track");
  h.tabs.delete(h.created[1].id); h.manager.onTabRemoved(h.created[1].id);
  await flush();
});
