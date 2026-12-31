(() => {
  const WAIT_MS = 20000;

  function isSupportedPage() {
    try {
      const url = new URL(location.href);
      return /^(?:https?:)$/.test(url.protocol) && url.hostname === "www.dropbox.com";
    } catch (_) { return false; }
  }

  function waitForDownloadButton() {
    return new Promise((resolve, reject) => {
      const find = () => document.querySelector('button[aria-label="Download"]');
      const button = find();
      if (button) { resolve(button); return; }
      const observer = new MutationObserver(() => {
        const found = find();
        if (!found) return;
        clearTimeout(timer);
        observer.disconnect();
        resolve(found);
      });
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(new Error("Dropbox's Download button did not appear."));
      }, WAIT_MS);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    });
  }

  async function run() {
    if (!isSupportedPage()) throw new Error("Dropbox opened an unsupported page.");
    const button = await waitForDownloadButton();
    // The sign-in prompt is optional. Watch before clicking to catch both a
    // synchronous modal and one rendered later, without delaying direct downloads.
    let timer;
    const observer = new MutationObserver(confirm);
    function confirm() {
      const choice = [...document.querySelectorAll('button')].find((item) =>
        item.textContent.trim() === "Or continue with download only");
      if (!choice) return;
      observer.disconnect();
      clearTimeout(timer);
      choice.click();
    }
    observer.observe(document.documentElement, { childList: true, subtree: true });
    timer = setTimeout(() => observer.disconnect(), WAIT_MS);
    button.click();
    confirm();
    return { phase: "clicked" };
  }

  globalThis.DropboxDownloadRunner = Object.freeze({ run });
})();
