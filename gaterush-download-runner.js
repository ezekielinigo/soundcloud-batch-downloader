(() => {
  const TIMEOUT_MS = 30000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const visible = (element) => {
    if (!element || element.hidden || element.closest('[hidden], [aria-hidden="true"]')) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const enabled = (element) => visible(element) && !element.disabled && element.getAttribute("aria-disabled") !== "true";
  const firstVisible = (selector) => [...document.querySelectorAll(selector)].find(visible);
  const text = (element) => (element?.textContent || "").replace(/\s+/g, " ").trim();

  function currentStep() {
    const download = firstVisible("button#download.ready");
    if (download) return { kind: "download", button: download };
    const name = firstVisible("#nameInput");
    const email = firstVisible("#emailInput");
    if (name && email) return { kind: "details", name, email };
    const connect = [...document.querySelectorAll("button.btn-soundcloud[data-go]")].find(visible);
    if (connect) return { kind: "connect", button: connect, comment: firstVisible("#commentInput") };
    const skip = [...document.querySelectorAll("button.skip[data-skip]")].find(visible);
    if (skip) return { kind: "instagram", button: skip };
    return null;
  }

  function setInput(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function waitFor(predicate, error) {
    const deadline = Date.now() + TIMEOUT_MS;
    while (Date.now() < deadline) {
      const result = predicate();
      if (result) return result;
      await sleep(200);
    }
    throw new Error(error);
  }

  async function notify(type, fields = {}) {
    const result = await browser.runtime.sendMessage({ type: `gaterush${type}`, ...fields });
    if (!result?.ok) throw new Error(result?.error || "The Gaterush run is no longer available.");
    return result;
  }

  async function run({ gateName = "", gateEmail = "", gateComment = "" } = {}) {
    const url = new URL(location.href);
    if (! /^(?:https?:)$/.test(url.protocol) || !/^(?:www\.)?gaterush\.me$/i.test(url.hostname) || url.pathname === "/") throw new Error("Gaterush opened an unsupported page.");
    for (let count = 0; count < 20; count++) {
      const step = await waitFor(currentStep, "Gaterush showed an unsupported gate step or the form did not appear.");
      await notify("Progress", { message: `Processing Gaterush: ${step.kind}…` });
      if (step.kind === "details") {
        setInput(step.name, gateName.trim() || globalThis.ExtensionSettings.DEFAULT_GATE_NAME);
        setInput(step.email, gateEmail.trim() || globalThis.ExtensionSettings.DEFAULT_GATE_EMAIL);
        const button = await waitFor(() => [...document.querySelectorAll("button.btn-theme[data-go]")].find((item) => enabled(item) && /^save\s*&\s*continue$/i.test(text(item))), "Gaterush's details submit button did not become available.");
        button.click();
      } else if (step.kind === "connect") {
        if (step.comment) setInput(step.comment, gateComment.trim() || globalThis.ExtensionSettings.DEFAULT_GATE_COMMENT);
        const button = await waitFor(() => enabled(step.button) && step.button, "Gaterush's SoundCloud button did not become available.");
        const expected = await notify("ExpectPopup", { kind: "connect" });
        button.click();
        await notify("WaitForPopup", { token: expected.token });
      } else if (step.kind === "instagram") {
        const button = await waitFor(() => enabled(step.button) && step.button, "Gaterush's Instagram skip button did not become available.");
        button.click();
      } else {
        const button = await waitFor(() => enabled(step.button) && step.button, "Gaterush's download button did not become available.");
        await notify("WaitingForDownload");
        button.click();
        return { phase: "clicked" };
      }
      await waitFor(() => { const next = currentStep(); return next && next.kind !== step.kind; }, `Gaterush did not advance after the ${step.kind} step.`);
    }
    throw new Error("Gaterush showed too many gate steps.");
  }

  globalThis.GaterushDownloadRunner = Object.freeze({ run });
})();
