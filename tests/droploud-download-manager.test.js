const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "..", "droploud-download-manager.js"), "utf8");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const url = "https://droploud.com/track/abc";

function harness({ settings = {}, realPopup = false, buttons = [], popupOpenTimeoutMs = 5000, deadlineTimeoutMs = 30000, onClaim = () => {} } = {}) {
  const messages = [];
  const created = [];
  const removed = [];
  const injections = [];
  const tabs = new Map();
  let manager;
  let nextId = 1;
  const browser = {
    runtime: { async sendMessage(message) { messages.push(message); } },
    storage: { local: { async get() { return { settings }; } } },
    windows: { async get(id) { return { type: id === 10 ? "popup" : "normal" }; } },
    tabs: {
      async create(options) { const tab = { id: nextId++, status: "loading", ...options }; tabs.set(tab.id, tab); created.push(tab); return { ...tab }; },
      async get(id) { if (!tabs.has(id)) throw new Error("missing"); return { ...tabs.get(id) }; },
      async update() {},
      async remove(id) { removed.push(id); tabs.delete(id); manager.onTabRemoved(id); }
    },
    scripting: { async executeScript(options) {
      injections.push(options);
      if (options.files) return [];
      if (!options.target.allFrames) return new Promise(() => {});
      const [kind, token, alreadyClicked] = options.args;
      if (realPopup) {
        const popupContext = {
          location: { protocol: "https:", hostname: "soundcloud.com" },
          getComputedStyle: () => ({ visibility: "visible" }),
          document: { querySelectorAll(selector) {
            if (selector === "button") return buttons;
            if (selector.startsWith("button#submit_approval")) return buttons.filter((button) => button.id === "submit_approval");
            if (selector === "button[aria-label='Repost']") return buttons.filter((button) => button.getAttribute("aria-label") === "Repost");
            return [];
          } },
          browser: { runtime: { async sendMessage(message) { const result = manager.onMessage(message, { tab: { id: options.target.tabId } }); onClaim(message); return result; } } }
        };
        const fn = vm.runInNewContext(`(${options.func.toString()})`, popupContext);
        return [{ frameId: 0, result: await fn(...options.args) }];
      }
      if (kind === "repost" && alreadyClicked) return [{ frameId: 0, result: "confirmed" }];
      const claimed = manager.onMessage({ type: "droploudPopupActing", kind, token }, { tab: { id: options.target.tabId } });
      return [{ frameId: 0, result: claimed.ok ? "clicked" : null }];
    } }
  };
  const context = { URL, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "settings.js"), "utf8"), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "gate-run-lifecycle.js"), "utf8"), context);
  vm.runInNewContext(source, context);
  manager = context.DroploudDownloadManager.create(browser, { deadlineTimeoutMs, popupOpenTimeoutMs, pollMs: 5, claimMs: 30 });
  return { manager, browser, messages, created, removed, injections, tabs };
}

async function start(mock, runId = "run") {
  await mock.manager.start({ runId, url });
  await flush();
  const tab = mock.created[0];
  mock.tabs.get(tab.id).status = "complete";
  mock.manager.onTabUpdated(tab.id, { status: "complete" }, mock.tabs.get(tab.id));
  await flush();
  return tab;
}

const send = (mock, root, type, fields = {}) => mock.manager.onMessage({ type, ...fields }, { tab: { id: root.id } });

async function finish(mock, root, id = 44) {
  send(mock, root, "droploudWaitingForDownload");
  await mock.manager.onDownloadCreated({ id, referrer: url, state: "complete", filename: "/tmp/song.wav" });
}

test("validates URLs and serializes Droploud runs", async () => {
  const h = harness();
  await assert.rejects(h.manager.start({ runId: "bad", url: "https://droploud.com.evil.test/track/abc" }), /not supported/);
  const root = await start(h);
  assert.equal((await h.manager.start({ runId: "run", url })).duplicate, true);
  await h.manager.start({ runId: "second", url: "https://droploud.com/gate/def" });
  assert.equal(h.created.length, 1);
  await finish(h, root);
  await flush();
  assert.equal(h.created.length, 2);
  h.manager.onTabRemoved(h.created[1].id);
  await flush();
});

test("closes only the expected Instagram popup and handles it before the wait is registered", async () => {
  const h = harness();
  const root = await start(h);
  const expected = send(h, root, "droploudExpectPopup", { kind: "instagram" });
  const unrelated = { id: 90, openerTabId: 8, url: "https://instagram.com/other", windowId: 10 };
  h.tabs.set(unrelated.id, unrelated);
  h.manager.onTabCreated(unrelated);
  const popup = { id: 91, openerTabId: root.id, url: "about:blank", windowId: 10 };
  h.tabs.set(popup.id, popup);
  h.manager.onTabCreated(popup);
  await flush();
  assert.equal((await send(h, root, "droploudWaitForPopup", { token: expected.token })).ok, true);
  assert.deepEqual(h.removed, [popup.id]);
  await finish(h, root);
});

test("handles SoundCloud authorization and repost popups without touching unrelated tabs", async () => {
  const h = harness();
  const root = await start(h);
  for (const kind of ["connect", "repost"]) {
    const expected = send(h, root, "droploudExpectPopup", { kind });
    const popup = { id: kind === "connect" ? 90 : 91, openerTabId: root.id, url: "https://soundcloud.com/example/track", windowId: 10 };
    h.tabs.set(popup.id, popup);
    h.manager.onTabCreated(popup);
    await flush();
    if (kind === "connect") { h.tabs.delete(popup.id); h.manager.onTabRemoved(popup.id); }
    const done = await send(h, root, "droploudWaitForPopup", { token: expected.token });
    assert.equal(done.ok, true);
    assert.ok(h.injections.some((injection) => injection.target.tabId === popup.id && injection.target.allFrames));
  }
  assert.ok(h.removed.includes(91));
  assert.ok(!h.removed.includes(root.id));
  await finish(h, root);
});

test("accepts a matching openerless popup only in a popup window", async () => {
  const h = harness();
  const root = await start(h);
  const expected = send(h, root, "droploudExpectPopup", { kind: "instagram" });
  const normal = { id: 90, url: "https://www.instagram.com/example", windowId: 20 };
  const popup = { id: 91, url: "https://www.instagram.com/example", windowId: 10 };
  h.tabs.set(normal.id, normal); h.manager.onTabCreated(normal);
  await flush();
  assert.deepEqual(h.removed, []);
  h.tabs.set(popup.id, popup); h.manager.onTabCreated(popup);
  await flush();
  assert.equal((await send(h, root, "droploudWaitForPopup", { token: expected.token })).ok, true);
  assert.deepEqual(h.removed, [popup.id]);
  await finish(h, root);
});

test("matches Firefox downloads by the Droploud page and tracks interruption", async () => {
  const h = harness();
  const root = await start(h);
  send(h, root, "droploudWaitingForDownload");
  assert.equal(await h.manager.onDownloadCreated({ id: 50, referrer: "https://unrelated.test/", state: "in_progress" }), false);
  assert.equal(await h.manager.onDownloadCreated({ id: 51, referrer: "https://droploud.com/", state: "in_progress", filename: "music.wav" }), true);
  assert.equal(await h.manager.onDownloadChanged({ id: 51, state: { current: "interrupted" }, error: { current: "NETWORK_FAILED" } }), true);
  assert.ok(h.messages.some((message) => message.state === "failed" && message.message === "NETWORK_FAILED"));
  assert.ok(!h.removed.includes(root.id));
});

test("respects the auto-close tab setting after a download begins", async () => {
  const h = harness({ settings: { autoCloseTabs: true, tabTimeout: 0 } });
  const root = await start(h);
  await finish(h, root);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(h.removed.includes(root.id));
});

function soundcloudButton({ label = "", text = "", pressed = "false", id = "" } = {}) {
  return { id, textContent: text, label, clicks: 0, disabled: false, isConnected: true,
    getAttribute(name) { return name === "aria-label" ? this.label : name === "aria-pressed" ? pressed : null; },
    getBoundingClientRect() { return { width: 20, height: 20 }; },
    click() { this.clicks++; }
  };
}

test("clicks the actual Allow control in the SoundCloud popup only once", async () => {
  const allow = soundcloudButton({ id: "submit_approval", text: "Allow" });
  const h = harness({ realPopup: true, buttons: [allow] });
  const root = await start(h);
  const expected = send(h, root, "droploudExpectPopup", { kind: "connect" });
  const popup = { id: 90, openerTabId: root.id, url: "https://soundcloud.com/connect", windowId: 10 };
  h.tabs.set(popup.id, popup); h.manager.onTabCreated(popup);
  await flush();
  assert.equal(allow.clicks, 1);
  h.manager.onTabUpdated(popup.id, { status: "complete" }, popup);
  await flush();
  assert.equal(allow.clicks, 1);
  h.tabs.delete(popup.id); h.manager.onTabRemoved(popup.id);
  assert.equal((await send(h, root, "droploudWaitForPopup", { token: expected.token })).ok, true);
  await finish(h, root);
});

test("clicks Repost and does not undo an existing repost", async () => {
  for (const label of ["Repost", "Undo repost", "Unpost / Edit repost"]) {
    const already = label !== "Repost";
    const repost = soundcloudButton({ label });
    const h = harness({ realPopup: true, buttons: [repost] });
    const root = await start(h);
    const expected = send(h, root, "droploudExpectPopup", { kind: "repost" });
    const popup = { id: 90, openerTabId: root.id, url: "https://soundcloud.com/artist/track", windowId: 10 };
    h.tabs.set(popup.id, popup); h.manager.onTabCreated(popup);
    if (!already) {
      await flush();
      assert.equal(repost.clicks, 1);
      assert.equal(h.removed.includes(popup.id), false);
      repost.label = "Unpost / Edit repost";
    }
    assert.equal((await send(h, root, "droploudWaitForPopup", { token: expected.token })).ok, true);
    assert.equal(repost.clicks, already ? 0 : 1);
    assert.ok(h.removed.includes(popup.id));
    await finish(h, root);
  }
});

for (const [kind, service] of [["instagram", "Instagram"], ["connect", "SoundCloud"], ["repost", "SoundCloud"]]) {
  test(`fails after the expected Droploud ${kind} popup does not open`, async () => {
    const h = harness({ popupOpenTimeoutMs: 20 });
    const root = await start(h);
    const expected = send(h, root, "droploudExpectPopup", { kind });
    const waiting = send(h, root, "droploudWaitForPopup", { token: expected.token });
    const result = await waiting;
    const message = `The ${service} window didn’t open. Your browser may have blocked a popup from Droploud.`;
    assert.equal(result.ok, false);
    assert.equal(result.error, message);
    await flush();
    assert.ok(h.messages.some((entry) => entry.state === "failed" && entry.message === message));
  });
}

test("does not fail when an owned SoundCloud popup opens but has not loaded yet", async () => {
  const h = harness({ popupOpenTimeoutMs: 20 });
  const root = await start(h);
  const expected = send(h, root, "droploudExpectPopup", { kind: "connect" });
  const popup = { id: 90, openerTabId: root.id, url: "about:blank", windowId: 10 };
  h.tabs.set(popup.id, popup); h.manager.onTabCreated(popup);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(h.messages.some((entry) => entry.state === "failed"), false);
  popup.url = "https://soundcloud.com/connect";
  h.manager.onTabUpdated(popup.id, { url: popup.url }, popup);
  await flush();
  h.tabs.delete(popup.id); h.manager.onTabRemoved(popup.id);
  assert.equal((await send(h, root, "droploudWaitForPopup", { token: expected.token })).ok, true);
  await finish(h, root);
});


test("fails instead of proceeding when SoundCloud never confirms the repost", async () => {
  const repost = soundcloudButton({ label: "Repost" });
  const h = harness({ realPopup: true, buttons: [repost], deadlineTimeoutMs: 35 });
  const root = await start(h);
  const expected = send(h, root, "droploudExpectPopup", { kind: "repost" });
  const popup = { id: 90, openerTabId: root.id, url: "https://soundcloud.com/artist/track", windowId: 10 };
  h.tabs.set(popup.id, popup); h.manager.onTabCreated(popup);
  const result = await send(h, root, "droploudWaitForPopup", { token: expected.token });
  assert.equal(result.ok, false);
  assert.match(result.error, /timed out after 30 seconds/);
  assert.ok(repost.clicks >= 1);
  assert.equal(h.removed.includes(popup.id), false);
  h.manager.onTabRemoved(root.id);
  await flush();
});

test("the automation deadline does not restart when a gate reports progress", async () => {
  const h = harness({ deadlineTimeoutMs: 50 });
  const root = await start(h);
  await new Promise((resolve) => setTimeout(resolve, 25));
  send(h, root, "droploudProgress", { message: "Another step" });
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.ok(h.messages.some((entry) => entry.state === "failed" && entry.message === "Download automation timed out after 30 seconds."));
});

test("reports premature closure of the Droploud download tab", async () => {
  const h = harness();
  const root = await start(h);
  h.manager.onTabRemoved(root.id);
  await flush();
  assert.ok(h.messages.some((entry) => entry.state === "failed" && entry.message === "Download tab was closed prematurely."));
});


test("retries if the repost button disappears after an action is claimed", async () => {
  const button = soundcloudButton({ label: "Repost" });
  let claims = 0;
  const h = harness({ realPopup: true, buttons: [button], onClaim(message) {
    if (message.type === "droploudPopupActing" && ++claims === 1) {
      button.isConnected = false;
      setTimeout(() => { button.isConnected = true; }, 10);
    }
  } });
  const root = await start(h);
  const expected = send(h, root, "droploudExpectPopup", { kind: "repost" });
  const popup = { id: 90, openerTabId: root.id, url: "https://soundcloud.com/artist/track", windowId: 10 };
  h.tabs.set(popup.id, popup); h.manager.onTabCreated(popup);
  await new Promise((resolve) => setTimeout(resolve, 55));
  assert.equal(button.clicks, 1);
  assert.equal(h.removed.includes(popup.id), false);
  button.label = "Unpost / Edit repost";
  assert.equal((await send(h, root, "droploudWaitForPopup", { token: expected.token })).ok, true);
  await finish(h, root);
});
