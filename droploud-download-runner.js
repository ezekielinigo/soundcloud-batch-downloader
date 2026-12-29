(() => {
  const STEP_TIMEOUT_MS = 30000;
  const POLL_MS = 200;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const text = (element) => (element?.textContent || "").replace(/\s+/g, " ").trim();

  function supportedPage() {
    try {
      const url = new URL(location.href);
      return url.protocol === "https:" && url.hostname === "droploud.com" && /^\/(?:track|gate)\/[^/]+\/?$/.test(url.pathname);
    } catch (_) { return false; }
  }

  function activeStage() {
    return document.querySelector(".dltg-stage.is-vis section.ds-gate-card")
      || document.querySelector(".dltg-stage.is-vis")
      || [...document.querySelectorAll("section.ds-gate-card")].find((section) => !section.closest(".dltg-stage") && visible(section))
      || null;
  }

  function visible(element) {
    if (!element || element.hidden || element.closest?.('[hidden], [aria-hidden="true"]')) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden";
  }

  function enabled(button) {
    return visible(button) && !button.disabled && button.getAttribute("aria-disabled") !== "true" && !button.classList.contains("ds-disabled");
  }

  function findButton(stage, predicate) {
    return [...stage.querySelectorAll("button")].find((button) => visible(button) && predicate(button));
  }

  function currentStep(stage) {
    if (!stage) return null;
    const email = stage.querySelector("#dltg-email");
    if (visible(email)) return { kind: "email", input: email };
    const instagramNext = stage.querySelector('button[data-honor-go]');
    const instagramAccounts = [...stage.querySelectorAll("button.ds-btn.ds-h32")].some(visible);
    if (visible(instagramNext) && (instagramAccounts || /instagram/i.test(instagramNext.getAttribute("aria-describedby") || ""))) {
      return { kind: "instagram" };
    }
    const connect = stage.querySelector("button.ds-sc-btn");
    if (visible(connect)) return { kind: "connect", button: connect };
    const repost = findButton(stage, (button) => /^open track on soundcloud$/i.test(text(button)));
    if (repost) return { kind: "repost", button: repost };
    const verify = findButton(stage, (button) => /^verify$/i.test(text(button)));
    if (verify) return { kind: "verify", button: verify };
    const skip = stage.querySelector("button.dtr-dlfollow-skip");
    if (visible(skip)) return { kind: "droploud-follow", button: skip };
    const download = findButton(stage, (button) => /^download$/i.test(text(button)) && button.matches(".ds-gate-wide"));
    if (download) return { kind: "download", button: download };
    const initial = findButton(stage, (button) => /^(?:(?:get|start|unlock)\s+)?free download$/i.test(text(button)) && button.matches(".ds-gate-wide"));
    if (initial) return { kind: "start", button: initial };
    return null;
  }

  function setInput(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function notify(type, fields = {}) {
    const result = await browser.runtime.sendMessage({ type, ...fields });
    if (!result?.ok) throw new Error(result?.error || "The Droploud background run is no longer available.");
    return result;
  }

  async function waitUntil(predicate, timeout, message) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const value = predicate();
      if (value) return value;
      await sleep(POLL_MS);
    }
    throw new Error(message);
  }

  async function waitForAdvance(stage, kind) {
    await waitUntil(() => {
      const nextStage = activeStage();
      const next = currentStep(nextStage);
      return nextStage && (nextStage !== stage || (next && next.kind !== kind));
    }, STEP_TIMEOUT_MS, `Droploud did not advance after the ${kind} step.`);
  }

  async function popupAction(kind, button) {
    const expected = await notify("droploudExpectPopup", { kind });
    if (!enabled(button)) throw new Error(`Droploud's ${kind} button is disabled.`);
    button.click();
    const response = await browser.runtime.sendMessage({ type: "droploudWaitForPopup", token: expected.token });
    if (!response?.ok) throw new Error(response?.error || `Droploud's ${kind} popup did not finish.`);
  }

  async function run({ gateEmail = "", gateComment = "" } = {}) {
    if (!supportedPage()) throw new Error("Droploud opened an unsupported page.");
    for (let steps = 0; steps < 50; steps++) {
      const current = await waitUntil(() => {
        const stage = activeStage();
        const step = currentStep(stage);
        return stage && step ? { stage, step } : null;
      }, STEP_TIMEOUT_MS, "Droploud showed an unsupported gate step or the form did not appear.");
      const { stage, step } = current;
      await notify("droploudProgress", { message: `Processing Droploud: ${step.kind}…` });
      if (step.kind === "email") {
        const email = gateEmail.trim() || globalThis.ExtensionSettings.DEFAULT_GATE_EMAIL;
        setInput(step.input, email);
        const form = step.input.closest("form") || stage;
        const consent = form.querySelector('input[type="checkbox"][required][name="consent"]');
        if (consent && !consent.checked) consent.click();
        const submit = await waitUntil(() => {
          const candidates = [...form.querySelectorAll('button[type="submit"], button.ds-gate-wide')];
          return candidates.find((button) => enabled(button) && (/submit|continue|next|free download|download/i.test(text(button)) || button.type === "submit"));
        }, STEP_TIMEOUT_MS, "Droploud's email submit button did not become available.");
        submit.click();
      } else if (step.kind === "instagram") {
        const count = [...stage.querySelectorAll("button.ds-btn.ds-h32")].filter(visible).length;
        if (!count) throw new Error("Droploud did not show an Instagram account button.");
        for (let index = 0; index < count; index++) {
          const buttons = [...stage.querySelectorAll("button.ds-btn.ds-h32")].filter(visible);
          if (!buttons[index]) throw new Error("Droploud's Instagram account list changed unexpectedly.");
          await popupAction("instagram", buttons[index]);
        }
        const next = await waitUntil(() => {
          const button = activeStage()?.querySelector('button[data-honor-go]');
          return enabled(button) && button;
        }, STEP_TIMEOUT_MS, "Droploud's Instagram continue button did not become available.");
        next.click();
      } else if (step.kind === "connect") {
        const comment = stage.querySelector("#dltg-sc-comment");
        if (visible(comment)) {
          setInput(comment, gateComment.trim() || globalThis.ExtensionSettings.DEFAULT_GATE_COMMENT);
          await sleep(POLL_MS);
        }
        await popupAction("connect", step.button);
      } else if (step.kind === "repost") {
        await popupAction("repost", step.button);
        // The gate normally stays on the same stage until Verify is clicked.
        const verify = await waitUntil(() => {
          const current = activeStage();
          return current && findButton(current, (button) => /^verify$/i.test(text(button)) && enabled(button));
        }, STEP_TIMEOUT_MS, "Droploud's repost Verify button did not appear.");
        const beforeVerify = currentStep(activeStage())?.kind || "repost";
        verify.click();
        await waitForAdvance(stage, beforeVerify);
        continue;
      } else if (step.kind === "download") {
        if (!enabled(step.button)) throw new Error("Droploud's final Download button is disabled.");
        await notify("droploudWaitingForDownload");
        step.button.click();
        return { phase: "clicked" };
      } else {
        if (!enabled(step.button)) throw new Error(`Droploud's ${step.kind} button is disabled.`);
        step.button.click();
      }
      await waitForAdvance(stage, step.kind);
    }
    throw new Error("Droploud showed too many gate steps.");
  }

  globalThis.DroploudDownloadRunner = Object.freeze({ run });
})();
