const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "hypeddit-download-runner.js"), "utf8");

function loadRunner({ href = "https://hypeddit.com/artist/track", button = null, immediateTimeout = false, emailForm = null, instagram = null, spotify = [] } = {}) {
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; }
    observe() {}
    disconnect() {}
  }
  const context = {
    URL,
    Event,
    location: { href },
    document: {
      documentElement: {},
      querySelectorAll: (selector) => selector.includes("instagram_status") ? (Array.isArray(instagram) ? instagram : instagram ? [instagram] : []) : spotify,
      querySelector: (selector) => {
        if (selector.includes("gateDownloadButton")) return button;
        if (selector.includes("instagram_status")) return instagram;
        if (selector === "#downloadProcess") return emailForm?.initial || null;
        if (selector.includes("email_to_downloads_next")) return emailForm?.submit || null;
        if (selector.includes("email_name")) return emailForm?.name || null;
        if (selector.includes("email_address")) return emailForm?.email || null;
        return null;
      }
    },
    MutationObserver: FakeMutationObserver,
    clearTimeout,
    setTimeout: immediateTimeout ? (callback) => { queueMicrotask(callback); return 1; } : setTimeout
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "settings.js"), "utf8"), context);
  vm.runInNewContext(source, context);
  return context.HypedditDownloadRunner;
}

test("accepts canonical Hypeddit gate URLs and rejects unsafe alternatives", () => {
  const runner = loadRunner();
  for (const url of [
    "https://hypeddit.com/track/abc123",
    "https://www.hypeddit.com/artist/release",
    "https://hypeddit.com/abc123"
  ]) assert.equal(runner.isSupportedPage(url), true, url);

  for (const url of [
    "http://hypeddit.com/artist/release",
    "https://example.com/artist/release",
    "https://hypeddit.com/one/two/three",
    "not a url"
  ]) assert.equal(runner.isSupportedPage(url), false, url);
});

test("opens the Instagram gate before continuing", async () => {
  let clicks = 0;
  const runner = loadRunner({ instagram: { getAttribute() { return "https://www.instagram.com/example"; }, click() { clicks += 1; } } });
  assert.equal((await runner.run()).phase, "instagram-opening");
  assert.equal(clicks, 1);
});

test("selects each Spotify and Instagram control in sequence", async () => {
  const clicks = [];
  const spotify = [0, 1].map((i) => ({ click() { clicks.push(`spotify${i}`); } }));
  const instagram = [0, 1].map((i) => ({ getAttribute() { return `https://www.instagram.com/user${i}`; }, click() { clicks.push(`instagram${i}`); } }));
  const runner = loadRunner({ spotify, instagram });
  await runner.run({ spotifyCompleted: 0 });
  await runner.run({ spotifyCompleted: 1 });
  await runner.run({ spotifyCompleted: 2, instagramCompleted: 0 });
  await runner.run({ spotifyCompleted: 2, instagramCompleted: 1 });
  assert.deepEqual(clicks, ["spotify0", "spotify1", "instagram0", "instagram1"]);
});

test("does not submit an incomplete email form", async () => {
  const runner = loadRunner({ emailForm: { submit: { click() { assert.fail("submitted without settings"); } } } });
  await assert.rejects(runner.run({ gateName: "Test", gateEmail: "test@example.test" }), /form is incomplete/i);
});

test("submits saved details before clicking the download button", async () => {
  let downloaded = false;
  const input = () => ({ value: "", dispatchEvent() {} });
  const steps = [];
  const emailForm = { name: input(), email: input(), initial: { click() { steps.push("open"); } }, submit: { click() { steps.push("submit"); } } };
  const button = { tagName: "A", id: "gateDownloadButton", click() { steps.push("download"); downloaded = true; } };
  const runner = loadRunner({ emailForm, button });
  const pending = runner.run({ gateName: "Test", gateEmail: "test@example.test" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(downloaded, false);
  await pending;
  assert.equal(emailForm.name.value, "Test");
  assert.equal(emailForm.email.value, "test@example.test");
  assert.deepEqual(steps, ["open", "submit", "download"]);
  assert.equal(downloaded, true);
});

test("submits an email-only gate without requiring a name field", async () => {
  const email = { value: "", dispatchEvent() {} };
  let submitted = false;
  let downloaded = false;
  const runner = loadRunner({
    emailForm: { email, initial: { click() {} }, submit: { click() { submitted = true; } } },
    button: { tagName: "A", id: "gateDownloadButton", click() { downloaded = true; } }
  });
  await runner.run({ gateEmail: "test@example.test" });
  assert.equal(email.value, "test@example.test");
  assert.equal(submitted, true);
  assert.equal(downloaded, true);
});

test("clicks the original hidden final button without replacing it", async () => {
  let clicks = 0;
  const button = {
    tagName: "A",
    id: "gateDownloadButton",
    click() { clicks += 1; }
  };
  const runner = loadRunner({ button });
  const result = await runner.run();
  assert.equal(clicks, 1);
  assert.deepEqual({ ...result }, { phase: "clicked" });
});

test("fails when the final button never appears", async () => {
  const runner = loadRunner({ immediateTimeout: true });
  await assert.rejects(runner.run(), /timed out waiting/i);
});

test("does not run on an unsupported page", async () => {
  const runner = loadRunner({ href: "https://example.com/artist/track" });
  await assert.rejects(runner.run(), /unsupported page/i);
});
