const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "..", "droploud-download-runner.js"), "utf8");

function harness(steps, settings = {}) {
  const events = [];
  let position = 0;
  let popupKind = "";
  let repostOpened = false;
  let stage;
  class Input {
    constructor() { this._value = ""; this.isConnected = true; }
    get value() { return this._value; }
    set value(value) { this._value = value; }
    dispatchEvent(event) { events.push(`input:${event.type}`); }
    closest(selector) { return selector === "form" ? stage : null; }
    getBoundingClientRect() { return { width: 20, height: 20 }; }
  }
  const email = new Input();
  const comment = new Input();
  const consent = { checked: false, click() { this.checked = true; events.push("consent"); } };
  const next = () => { position++; stage = makeStage(); };
  function button(label, onClick, options = {}) {
    return {
      textContent: label, type: options.type || "button", disabled: Boolean(options.disabled),
      classList: { contains: (value) => value === "ds-disabled" && Boolean(options.disabled) },
      getAttribute: (name) => name === "aria-disabled" && options.disabled ? "true" : null,
      getBoundingClientRect: () => ({ width: 20, height: 20 }),
      closest: () => null,
      matches: (selector) => selector === ".ds-gate-wide" && options.wide !== false,
      click() { events.push(`click:${label}`); onClick?.(); }
    };
  }
  function makeStage() {
    const kind = steps[position];
    const current = { kind };
    current.getBoundingClientRect = () => ({ width: 20, height: 20 });
    current.closest = () => null;
    const buttons = [];
    if (kind === "start") buttons.push(button("Free download", next));
    if (kind === "email") buttons.push(button("Free download", () => { assert.equal(consent.checked, true); assert.equal(email.value, settings.gateEmail?.trim() || "batman@gmail.com"); next(); }, { type: "submit" }));
    if (kind === "instagram") {
      buttons.push(button("Open A", null, { wide: false }), button("Open B", null, { wide: false }));
      current.instagramNext = button("I've done it", next);
      buttons.push(current.instagramNext);
    }
    if (kind === "connect") current.connect = button("Connect with SoundCloud", null, { wide: false });
    if (kind === "repost") {
      buttons.push(button("Open track on SoundCloud", () => { repostOpened = true; }));
      current.verify = button("Verify", next);
    }
    if (kind === "droploud-follow") current.skip = button("I'm done, continue", next);
    if (kind === "download") buttons.push(button("Download", () => events.push("download")));
    if (current.connect) buttons.push(current.connect);
    if (current.skip) buttons.push(current.skip);
    current.querySelector = (selector) => {
      if (selector === "#dltg-email" && kind === "email") return email;
      if (selector === '#dltg-sc-comment' && kind === "connect") return comment;
      if (selector === 'input[type="checkbox"][required][name="consent"]' && kind === "email") return consent;
      if (selector === 'button[data-honor-go]' && kind === "instagram") return current.instagramNext;
      if (selector === "button.ds-sc-btn" && kind === "connect") return current.connect;
      if (selector === "button.dtr-dlfollow-skip" && kind === "droploud-follow") return current.skip;
      return null;
    };
    current.querySelectorAll = (selector) => {
      if (selector === "button") return kind === "repost" && repostOpened ? [...buttons, current.verify] : buttons;
      if (selector === "button.ds-btn.ds-h32" && kind === "instagram") return buttons.slice(0, 2);
      if (selector === 'button[type="submit"], button.ds-gate-wide' && kind === "email") return buttons;
      return [];
    };
    return current;
  }
  stage = makeStage();
  const browser = { runtime: { async sendMessage(message) {
    if (message.type === "droploudExpectPopup") { popupKind = message.kind; events.push(`expect:${popupKind}`); return { ok: true, token: 7 }; }
    if (message.type === "droploudWaitForPopup") { events.push(`close:${popupKind}`); if (popupKind === "connect") next(); return { ok: true }; }
    events.push(message.type);
    return { ok: true };
  } } };
  const document = { querySelector: () => stage, querySelectorAll: () => [] };
  const context = { browser, document, HTMLInputElement: Input, Event: class { constructor(type) { this.type = type; } }, location: { href: "https://droploud.com/track/example" }, URL, getComputedStyle: () => ({ visibility: "visible" }), setTimeout: (fn) => setTimeout(fn, 0), Date };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "settings.js"), "utf8"), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "gate-page-actions.js"), "utf8"), context);
  vm.runInNewContext(source, context);
  return { run: () => context.DroploudDownloadRunner.run(settings), events, email, comment, consent };
}

test("handles every requested gate step and two Instagram popups", async () => {
  const h = harness(["start", "email", "instagram", "connect", "repost", "droploud-follow", "download"], { gateEmail: "fan@example.test", gateComment: "Great tune" });
  assert.equal((await h.run()).phase, "clicked");
  assert.equal(h.email.value, "fan@example.test");
  assert.equal(h.comment.value, "Great tune");
  assert.equal(h.consent.checked, true);
  assert.equal(h.events.filter((e) => e === "expect:instagram").length, 2);
  assert.ok(h.events.includes("click:I've done it"));
  assert.ok(h.events.indexOf("close:repost") < h.events.indexOf("click:Verify"));
  assert.equal(h.events.filter((e) => e === "download").length, 1);
});

test("handles gates in a different order and uses the default comment", async () => {
  const h = harness(["connect", "instagram", "email", "download"], { gateEmail: "fan@example.test", gateComment: "  " });
  assert.equal((await h.run()).phase, "clicked");
  assert.equal(h.comment.value, "heart!");
  assert.ok(h.events.indexOf("expect:connect") < h.events.indexOf("click:Free download"));
});

test("uses the Hypeddit default email when the saved address is blank", async () => {
  for (const gateEmail of ["", "   "]) {
    const h = harness(["email", "download"], { gateEmail });
    assert.equal((await h.run()).phase, "clicked");
    assert.equal(h.email.value, "batman@gmail.com");
    assert.equal(h.consent.checked, true);
  }
});
