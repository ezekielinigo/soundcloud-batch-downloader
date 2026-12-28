(() => {
  const WAIT_TIMEOUT_MS = 25000;
  const BUTTON_SELECTOR = "a#gateDownloadButton.free_dwln:is([data-type='gate'], [data-type='linkGate'])";
  const DEFAULT_GATE_NAME = "batman";
  const DEFAULT_GATE_EMAIL = "batman@gmail.com";

  function isSupportedPage(value = location.href) {
    try {
      const url = new URL(value);
      return url.protocol === "https:"
        && /^(?:www\.)?hypeddit\.com$/i.test(url.hostname)
        && /^\/[^/]+(?:\/[^/]+)?\/?$/.test(url.pathname);
    } catch (_) {
      return false;
    }
  }

  function waitForButton() {
    return new Promise((resolve, reject) => {
      const find = () => document.querySelector(BUTTON_SELECTOR);
      const existing = find();
      if (existing) {
        resolve(existing);
        return;
      }

      const observer = new MutationObserver(() => {
        const button = find();
        if (!button) return;
        clearTimeout(timeout);
        observer.disconnect();
        resolve(button);
      });
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error("Timed out waiting for Hypeddit's final Download button."));
      }, WAIT_TIMEOUT_MS);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    });
  }

  async function run({ spotifyCompleted = 0, instagramCompleted = 0, gateName = "", gateEmail = "" } = {}) {
    if (!isSupportedPage()) throw new Error("Hypeddit opened an unsupported page.");
    const spotify = document.querySelectorAll("a#login_to_sp.hype-btn-social.hype-btn-spotify[data-type='spotify']")[spotifyCompleted];
    if (spotify) {
      spotify.click();
      return { phase: "spotify-verification" };
    }
    const instagram = document.querySelectorAll(".ig #instagram_status a.hype-btn-instagram")[instagramCompleted];
    if (instagram) {
      const instagramUrl = instagram.getAttribute("data-url");
      instagram.click();
      return { phase: "instagram-opening", instagramUrl };
    }
    const emailStep = document.querySelector(".email #step_email #email_to_downloads_next");
    if (emailStep) {
      gateName = gateName.trim() || DEFAULT_GATE_NAME.trim();
      gateEmail = gateEmail.trim() || DEFAULT_GATE_EMAIL.trim();
      const name = document.querySelector(".email #step_email #email_name");
      const email = document.querySelector(".email #step_email #email_address");
      if (!email) throw new Error("Hypeddit's email form is incomplete.");
      if (!gateEmail || (name && !gateName)) return { phase: "settings-required" };
      const initialDownload = document.querySelector("#downloadProcess");
      if (!initialDownload) throw new Error("Hypeddit's initial Download control is missing.");
      initialDownload.click();
      if (name) name.value = gateName.trim();
      email.value = gateEmail.trim();
      for (const input of [name, email].filter(Boolean)) {
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
      emailStep.click();
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const button = await waitForButton();
    if (button.tagName !== "A" || button.id !== "gateDownloadButton") {
      throw new Error("Hypeddit's final Download control had an unexpected structure.");
    }
    if (button.getAttribute?.("data-type") === "linkGate") {
      setTimeout(() => button.click(), 0);
      return { phase: "clicked" };
    }
    button.click();
    return { phase: "clicked" };
  }

  globalThis.HypedditDownloadRunner = Object.freeze({ isSupportedPage, run });
})();
