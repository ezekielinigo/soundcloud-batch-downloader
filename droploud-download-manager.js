(() => {
  function isDroploudUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname === "droploud.com" && /^\/(?:track|gate)\/[^/]+\/?$/.test(url.pathname);
    } catch (_) { return false; }
  }

  function isGaterushUrl(value) {
    try {
      const url = new URL(value);
      return /^(?:https?:)$/.test(url.protocol) && /^(?:www\.)?gaterush\.me$/i.test(url.hostname) && url.pathname !== "/";
    } catch (_) { return false; }
  }

  function samePage(left, right) {
    try {
      const a = new URL(left);
      const b = new URL(right);
      a.hash = "";
      b.hash = "";
      return a.href === b.href;
    } catch (_) { return false; }
  }

  function isHost(value, pattern) {
    try { const url = new URL(value); return url.protocol === "https:" && pattern.test(url.hostname); } catch (_) { return false; }
  }

  function filename(download) {
    return (typeof download?.filename === "string" ? download.filename : "").split(/[\\/]/).pop() || "";
  }

  function create(browser, options = {}) {
    const gaterush = options.service === "gaterush";
    const service = gaterush ? "Gaterush" : "Droploud";
    const prefix = gaterush ? "gaterush" : "droploud";
    const supportedUrl = gaterush ? isGaterushUrl : isDroploudUrl;
    const popupOpenTimeout = options.popupOpenTimeoutMs ?? 5000;
    const deadlineTimeout = options.deadlineTimeoutMs ?? 30000;
    const pollMs = options.pollMs ?? 400;
    const claimMs = options.claimMs ?? 2000;
    const queue = [];
    const runsById = new Map();
    const runsByTab = new Map();
    const runsByDownload = new Map();
    let active = null;
    let token = 0;

    async function progress(run, state, message = "") {
      try { await browser.runtime.sendMessage({ type: `${prefix}DownloadProgress`, runId: run.runId, state, message }); } catch (_) { /* sidebar closed */ }
    }

    function release(run) {
      if (active === run) active = null;
    }

    function completePending(run, result) {
      const pending = run.pending;
      if (!pending || pending.settled) return;
      pending.settled = true;
      clearTimeout(pending.openTimer);
      pending.resolve(result);
    }

    async function removePopup(run) {
      const pending = run.pending;
      if (!Number.isInteger(pending?.tabId)) return;
      const tabId = pending.tabId;
      runsByTab.delete(tabId);
      try { await browser.tabs.remove(tabId); } catch (_) { /* already closed */ }
    }

    async function fail(run, error) {
      if (!run || run.finished) return;
      run.finished = true;
      clearTimeout(run.deadlineTimer);
      const index = queue.indexOf(run);
      if (index >= 0) queue.splice(index, 1);
      runsById.delete(run.runId);
      runsByTab.delete(run.rootTabId);
      completePending(run, { ok: false, error: String(error?.message || error) });
      if (run.pending?.kind === "repost" && run.pending.acted) runsByTab.delete(run.pending.tabId);
      else await removePopup(run);
      release(run);
      await progress(run, "failed", String(error?.message || error));
      void pump();
    }

    async function invokeRunner(run) {
      if (run.finished || run.executing || run.phase !== "opening") return;
      run.executing = true;
      try {
        const tab = await browser.tabs.get(run.rootTabId);
        if (!supportedUrl(tab.url)) return;
        run.pageUrls.add(tab.url);
        run.phase = "processing";
        const settings = await globalThis.ExtensionSettings.readSettings(browser);
        run.settings = settings;
        await progress(run, "processing", `Processing the ${service} gate…`);
        await browser.scripting.executeScript({ target: { tabId: run.rootTabId }, files: ["settings.js", gaterush ? "gaterush-download-runner.js" : "droploud-download-runner.js"] });
        const result = await browser.scripting.executeScript({
          target: { tabId: run.rootTabId },
          func: (settings, useGaterush) => (useGaterush ? globalThis.GaterushDownloadRunner : globalThis.DroploudDownloadRunner).run(settings),
          args: [{ gateName: typeof settings.gateName === "string" ? settings.gateName : "", gateEmail: typeof settings.gateEmail === "string" ? settings.gateEmail : "", gateComment: typeof settings.gateComment === "string" ? settings.gateComment : "" }, gaterush]
        });
        if (run.finished || run.phase === "downloading") return;
        const main = result.find((entry) => entry.frameId === 0) || result[0];
        if (main?.error) throw new Error(main.error.message || String(main.error));
        if (main?.result?.phase !== "clicked" || run.phase !== "waiting-for-download") throw new Error(`${service} automation returned an invalid response.`);
      } catch (error) {
        if (!run.finished && run.phase !== "downloading") await fail(run, error);
      } finally {
        run.executing = false;
      }
    }

    async function pump() {
      if (active || !queue.length) return;
      const run = queue.shift();
      active = run;
      run.phase = "opening";
      run.deadlineTimer = setTimeout(() => void fail(run, "Download automation timed out after 30 seconds."), deadlineTimeout);
      await progress(run, "opening", `Opening ${service} in a background tab…`);
      try {
        const tab = await browser.tabs.create({ url: run.url, active: false });
        if (run.finished) { await browser.tabs.remove(tab.id).catch(() => {}); return; }
        run.rootTabId = tab.id;
        runsByTab.set(tab.id, run);
        try { await browser.tabs.update(tab.id, { muted: true }); } catch (_) { /* tab may have closed */ }
        const current = await browser.tabs.get(tab.id);
        if (current.status === "complete" && supportedUrl(current.url)) void invokeRunner(run);
      } catch (error) { await fail(run, error); }
    }

    async function start(message) {
      const runId = typeof message?.runId === "string" ? message.runId : "";
      if (!runId) throw new Error(`The ${service} download request is missing its report item.`);
      if (!supportedUrl(message?.url)) throw new Error(`The requested ${service} URL is not supported.`);
      if (runsById.has(runId)) return { started: false, duplicate: true };
      const run = { runId, url: message.url, rootTabId: null, pageUrls: new Set([message.url]), phase: "queued", finished: false, executing: false, pending: null, settings: {} };
      runsById.set(runId, run);
      queue.push(run);
      await progress(run, "queued", `Queued for ${service} download.`);
      void pump();
      return { started: true, queued: active !== run };
    }

    function onMessage(message, sender) {
      const run = runsByTab.get(sender?.tab?.id);
      if (!run || run.finished) return { ok: false, error: `This ${service} run is no longer active.` };
      if (message.type === `${prefix}PopupActing`) {
        const pending = run.pending;
        if (!pending || pending.tabId !== sender.tab.id || pending.token !== message.token || pending.kind !== message.kind) return { ok: false, error: "Unexpected SoundCloud popup." };
        if (pending.claimUntil && Date.now() < pending.claimUntil) return { ok: false, error: "The popup action is already in progress." };
        // A short lease prevents simultaneous frame clicks while allowing a retry
        // if the document navigates or the button disappears before the click.
        pending.claimUntil = Date.now() + claimMs;
        if (pending.kind === "connect") pending.acted = true;
        return { ok: true };
      }
      if (sender.tab.id !== run.rootTabId) return { ok: false, error: `Unexpected ${service} sender.` };
      if (message.type === `${prefix}Progress`) {
        void progress(run, "processing", typeof message.message === "string" ? message.message : `Processing the ${service} gate…`);
        return { ok: true };
      }
      if (message.type === `${prefix}WaitingForDownload`) {
        run.phase = "waiting-for-download";
        void progress(run, "processing", `Waiting for Firefox to start the ${service} download…`);
        return { ok: true };
      }
      if (message.type === `${prefix}ExpectPopup`) {
        if (!['instagram', 'connect', 'repost'].includes(message.kind)) return { ok: false, error: `Unknown ${service} popup type.` };
        if (run.pending) return { ok: false, error: `A ${service} popup is already being handled.` };
        const pending = { token: ++token, kind: message.kind, candidates: new Map(), tabId: null, acted: false, settled: false, handling: false };
        pending.promise = new Promise((resolve) => { pending.resolve = resolve; });
        run.pending = pending;
        pending.openTimer = setTimeout(() => {
          const popupService = pending.kind === "instagram" ? "Instagram" : "SoundCloud";
          void fail(run, `The ${popupService} window didn’t open. Your browser may have blocked a popup from ${service}.`);
        }, popupOpenTimeout);
        if (message.kind === "connect") void progress(run, "processing", "Connecting SoundCloud; sign in in the popup if needed…");
        return { ok: true, token: pending.token };
      }
      if (message.type === `${prefix}WaitForPopup`) {
        const pending = run.pending;
        if (!pending || pending.token !== message.token) return { ok: false, error: `The ${service} popup is no longer available.` };
        return pending.promise.then(async (result) => {
          if (!result.ok && run.pending === pending) {
            if (pending.kind === "repost" && pending.acted) runsByTab.delete(pending.tabId);
            else await removePopup(run);
          }
          if (run.pending === pending) run.pending = null;
          return result;
        });
      }
      return undefined;
    }

    async function handleSoundcloudPopup(run, pending, tabId) {
      if (pending.handling || pending.settled || (pending.kind === "connect" && pending.acted)) return;
      pending.handling = true;
      try {
        while (!run.finished && run.pending === pending && !pending.settled) {
          const tab = await browser.tabs.get(tabId);
          if (!isHost(tab.url, /^(?:[^.]+\.)*soundcloud\.com$/i)) { await new Promise((resolve) => setTimeout(resolve, pollMs)); continue; }
          const results = await browser.scripting.executeScript({
            target: { tabId, allFrames: true },
            func: async (kind, token, waitForConfirmation, messagePrefix) => {
              if (!/^(?:[^.]+\.)*soundcloud\.com$/i.test(location.hostname) || location.protocol !== "https:") return null;
              const visible = (button) => {
                if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") return false;
                const rect = button.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0 && getComputedStyle(button).visibility !== "hidden";
              };
              if (kind === "repost") {
                const already = [...document.querySelectorAll("button")].find((button) => visible(button) && (/^(?:undo repost|remove repost|reposted|unpost \/ edit repost)$/i.test(button.getAttribute("aria-label") || "") || (button.getAttribute("aria-label") === "Repost" && button.getAttribute("aria-pressed") === "true")));
                if (already) return "confirmed";
              }
              if (waitForConfirmation) return null;
              const selector = kind === "connect" ? "button#submit_approval[type='submit']" : "button[aria-label='Repost']";
              const button = [...document.querySelectorAll(selector)].find(visible);
              if (!button || (kind === "connect" && !/^allow$/i.test(button.textContent.trim()))) return null;
              const result = await browser.runtime.sendMessage({ type: `${messagePrefix}PopupActing`, kind, token });
              if (!result?.ok || !button.isConnected || !visible(button)) return null;
              if (kind === "repost" && button.getAttribute("aria-label") !== "Repost") return null;
              button.click();
              return "clicked";
            },
            args: [pending.kind, pending.token, pending.kind === "repost" && Date.now() < (pending.claimUntil || 0), prefix]
          });
          if (pending.kind === "repost" && results.some((entry) => entry.result === "clicked")) pending.acted = true;
          if (pending.kind === "repost" && results.some((entry) => entry.result === "confirmed")) {
            await removePopup(run);
            completePending(run, { ok: true });
            break;
          }
          if (pending.kind === "connect" && results.some((entry) => entry.result === "clicked")) break;
          await new Promise((resolve) => setTimeout(resolve, pollMs));
        }
      } catch (error) {
        // A popup may navigate or close while Firefox is injecting the script.
        if (!run.finished && !pending.settled) {
          try {
            await browser.tabs.get(tabId);
            setTimeout(() => { void handleSoundcloudPopup(run, pending, tabId); }, pollMs);
          } catch (_) {
            if (pending.kind === "connect") completePending(run, !gaterush || pending.acted ? { ok: true } : { ok: false, error: "The SoundCloud popup closed before authorization." });
            else completePending(run, { ok: false, error: "The SoundCloud popup closed before the repost was confirmed." });
          }
        }
      } finally { pending.handling = false; }
    }

    async function considerPopup(run, tab) {
      const pending = run.pending;
      if (!pending || pending.settled || pending.tabId != null || !Number.isInteger(tab?.id)) return;
      const candidate = pending.candidates.get(tab.id);
      if (!candidate) return;
      const hasOpener = candidate.openerTabId === run.rootTabId;
      if (!hasOpener) {
        if (candidate.openerTabId != null) return;
        const matches = pending.kind === "instagram"
          ? isHost(tab.url, /^(?:www\.)?instagram\.com$/i)
          : isHost(tab.url, /^(?:[^.]+\.)*soundcloud\.com$/i);
        if (!matches) return;
        try { if ((await browser.windows.get(tab.windowId)).type !== "popup") return; } catch (_) { return; }
      }
      if (run.pending !== pending || pending.settled || pending.tabId != null) return;
      if (pending.kind !== "instagram" && !isHost(tab.url, /^(?:[^.]+\.)*soundcloud\.com$/i)) return;
      if (pending.kind === "instagram" && !hasOpener && !isHost(tab.url, /^(?:www\.)?instagram\.com$/i)) return;
      clearTimeout(pending.openTimer);
      pending.tabId = tab.id;
      runsByTab.set(tab.id, run);
      if (pending.kind === "instagram") {
        await removePopup(run);
        completePending(run, { ok: true });
      } else {
        void handleSoundcloudPopup(run, pending, tab.id);
      }
    }

    function onTabCreated(tab) {
      const run = active;
      if (!run?.pending || run.pending.settled || !Number.isInteger(tab?.id) || tab.id === run.rootTabId) return;
      run.pending.candidates.set(tab.id, { openerTabId: tab.openerTabId });
      if (tab.openerTabId === run.rootTabId) clearTimeout(run.pending.openTimer);
      void considerPopup(run, tab);
    }

    function onTabUpdated(tabId, changeInfo, tab) {
      const run = runsByTab.get(tabId);
      if (run && !run.finished && tabId === run.rootTabId) {
        if (supportedUrl(changeInfo.url || tab?.url)) run.pageUrls.add(changeInfo.url || tab.url);
        if (run.phase === "opening" && changeInfo.status === "complete") void invokeRunner(run);
      }
      const current = active;
      if (current?.pending?.candidates.has(tabId)) void considerPopup(current, { ...tab, id: tabId, url: changeInfo.url || tab?.url });
      if (run?.pending?.tabId === tabId && !run.pending.handling && !run.pending.settled && run.pending.kind !== "instagram") void handleSoundcloudPopup(run, run.pending, tabId);
    }

    function onTabRemoved(tabId) {
      const run = runsByTab.get(tabId);
      if (!run) return;
      runsByTab.delete(tabId);
      if (tabId === run.rootTabId) {
        if (!run.finished && run.phase !== "downloading") void fail(run, "Download tab was closed prematurely.");
        return;
      }
      const pending = run.pending;
      if (pending?.tabId === tabId && !pending.settled) {
        completePending(run, pending.kind === "connect" ? (!gaterush || pending.acted ? { ok: true } : { ok: false, error: "The SoundCloud popup closed before authorization." }) : { ok: false, error: "The SoundCloud popup closed before the repost was confirmed." });
      }
    }

    async function onDownloadCreated(download) {
      const run = active;
      if (!run || run.finished || run.phase !== "waiting-for-download") return false;
      const matchesPage = [...run.pageUrls].some((url) => samePage(url, download.referrer) || samePage(url, download.url) || samePage(url, download.finalUrl));
      // Cross-origin downloads can expose only the page's origin as referrer.
      let matchesOrigin = false;
      try {
        const referrer = new URL(download.referrer);
        matchesOrigin = (gaterush ? /^(?:https?:)$/.test(referrer.protocol) : referrer.protocol === "https:") && (gaterush ? /^(?:www\.)?gaterush\.me$/i.test(referrer.hostname) : referrer.hostname === "droploud.com")
          && referrer.pathname === "/" && !referrer.search;
      } catch (_) { /* no referrer */ }
      if (!matchesPage && !matchesOrigin) return false;
      clearTimeout(run.deadlineTimer);
      run.phase = "downloading";
      run.filename = filename(download);
      run.downloadId = download.id;
      runsByDownload.set(download.id, run);
      runsByTab.delete(run.rootTabId);
      release(run);
      await progress(run, "downloading", run.filename || "Firefox is downloading the file…");
      if (run.settings.autoCloseTabs === true) {
        const delay = Number.isInteger(run.settings.tabTimeout) && run.settings.tabTimeout >= 0 ? run.settings.tabTimeout : 30000;
        setTimeout(() => { void browser.tabs.remove(run.rootTabId).catch(() => {}); }, delay);
      }
      if (download.state === "complete" || download.error) await finishDownload(run, download.error ? "failed" : "finished", download.error || run.filename || "Download complete.");
      void pump();
      return true;
    }

    async function finishDownload(run, state, message) {
      if (run.finished) return;
      run.finished = true;
      runsById.delete(run.runId);
      runsByDownload.delete(run.downloadId);
      await progress(run, state, message);
    }

    async function onDownloadChanged(delta) {
      const run = runsByDownload.get(delta?.id);
      if (!run || run.finished) return false;
      if (delta.filename?.current) run.filename = filename({ filename: delta.filename.current });
      if (delta.state?.current === "complete") await finishDownload(run, "finished", run.filename || "Download complete.");
      else if (delta.state?.current === "interrupted" || delta.error?.current) await finishDownload(run, "failed", delta.error?.current || `The ${service} download was interrupted.`);
      else return false;
      return true;
    }

    return Object.freeze({ start, onMessage, onTabCreated, onTabUpdated, onTabRemoved, onDownloadCreated, onDownloadChanged });
  }

  globalThis.DroploudDownloadManager = Object.freeze({ create, isDroploudUrl });
  globalThis.GaterushDownloadManager = Object.freeze({ create: (browser, options = {}) => create(browser, { ...options, service: "gaterush" }), isGaterushUrl });
})();
