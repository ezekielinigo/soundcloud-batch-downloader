const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function harness() {
  let now = 0, next = 0;
  const timers = new Map();
  const context = {
    setTimeout(callback, delay) { const id = ++next; timers.set(id, { callback, time: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "gate-run-lifecycle.js"), "utf8"), context);
  const lifecycle = context.GateRunLifecycle.create({ deadlineTimeoutMs: 30, popupOpenTimeoutMs: 5 });
  return {
    first: lifecycle.adapter("first"), second: lifecycle.adapter("second"),
    tick(ms) {
      const target = now + ms;
      while (true) {
        const nextTimer = [...timers].filter(([, timer]) => timer.time <= target).sort((a, b) => a[1].time - b[1].time)[0];
        if (!nextTimer) break;
        now = nextTimer[1].time; timers.delete(nextTimer[0]); nextTimer[1].callback();
      }
      now = target;
    }
  };
}

test("queued runs receive their full deadline only after they start", () => {
  const h = harness(), events = [];
  const a = { runId: "a" }, b = { runId: "b" };
  h.first.register(a, { open: () => events.push("open a"), onTimeout: () => events.push("timeout a") });
  h.second.register(b, { open: () => events.push("open b"), onTimeout: () => events.push("timeout b") });
  h.first.pump(); h.tick(25);
  assert.deepEqual(events, ["open a"]);
  h.first.release(a); h.first.remove(a); h.second.pump();
  h.tick(29);
  assert.deepEqual(events, ["open a", "open b"]);
  h.tick(1);
  assert.deepEqual(events, ["open a", "open b", "timeout b"]);
  h.second.release(b); h.second.remove(b);
});

test("popup timers can be cleared without affecting the overall deadline", () => {
  const h = harness(), events = [], run = { runId: "a" }, popup = {};
  h.first.register(run, { open() {}, onTimeout: () => events.push("deadline") });
  h.first.pump();
  h.first.startPopupTimer(popup, () => events.push("popup"));
  h.first.clearPopupTimer(popup);
  h.tick(5);
  assert.deepEqual(events, []);
  h.tick(25);
  assert.deepEqual(events, ["deadline"]);
  h.first.release(run); h.first.remove(run);
});
