(() => {
  const DEFAULT_TIMEOUT_MS = 30000;

  function isHypedditUrl(value) {
    try {
      const url = new URL(value);
      return /^(?:https?:)$/.test(url.protocol)
        && /^(?:www\.)?hypeddit\.com$/i.test(url.hostname)
        && /^\/[^/]+(?:\/[^/]+)?\/?$/.test(url.pathname);
    } catch (_) {
      return false;
    }
  }

  function isDropboxUrl(value) {
    try { const url = new URL(value); return /^(?:https?:)$/.test(url.protocol) && url.hostname === "www.dropbox.com"; } catch (_) { return false; }
  }

  function comparableUrl(value) {
    try {
      const url = new URL(value);
      url.hash = "";
      return url.href;
    } catch (_) {
      return "";
    }
  }

  function hostnameOf(value) {
    try { return new URL(value).hostname.toLowerCase(); } catch (_) { return ""; }
  }

  function instagramDestination(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || !/^(?:www\.)?instagram\.com$/i.test(url.hostname)) return "";
      return url.pathname.replace(/\/+$/, "").toLowerCase();
    } catch (_) { return ""; }
  }

  function create(browser, { timeoutMs = DEFAULT_TIMEOUT_MS, popupOpenTimeoutMs = 5000, lifecycle: sharedLifecycle } = {}) {
    const lifecycle = (sharedLifecycle || globalThis.GateRunLifecycle.create({ deadlineTimeoutMs: timeoutMs, popupOpenTimeoutMs })).adapter("hypeddit");
    const pump = () => lifecycle.pump();

    async function sendProgress(run, state, message = "") {
      try {
        await browser.runtime.sendMessage({ type: "hypedditDownloadProgress", runId: run.runId, state, message });
      } catch (_) {
        // The sidebar may be closed while a background-owned run continues.
      }
    }

    function rememberPage(run, value) {
      const url = comparableUrl(value);
      if (url) run.pageUrls.add(url);
    }

    async function ownTab(run, tab) {
      if (!Number.isInteger(tab?.id)) return;
      lifecycle.addTab(run, tab.id);
      rememberPage(run, tab.url);
      try { await browser.tabs.update(tab.id, { muted: true }); } catch (_) { /* the tab may already have closed */ }
    }

    async function closeOwnedTabs(run) {
      await lifecycle.closeOwnedTabs(browser, run);
    }

    function clearPopupTimer(run) {
      lifecycle.clearPopupTimer(run);
    }

    function waitForPopup(run, service) {
      clearPopupTimer(run);
      lifecycle.startPopupTimer(run, () => {
        void fail(run, new Error(`The ${service} window didn’t open. Your browser may have blocked a popup from Hypeddit.`));
      });
    }

    function releaseActive(run) {
      lifecycle.release(run);
    }

    async function fail(run, error) {
      if (!run || run.finished) return;
      run.finished = true;
      clearPopupTimer(run);
      releaseActive(run);
      lifecycle.remove(run);
      await closeOwnedTabs(run);
      await sendProgress(run, "failed", error instanceof Error ? error.message : String(error));
      void pump();
    }

    function downloadMatches(run, download) {
      if (!run || run.phase !== "waiting-for-download") return false;
      const referrer = comparableUrl(download?.referrer);
      if (referrer && /^(?:www\.)?hypeddit\.com$/i.test(hostnameOf(referrer))) return true;
      if (referrer && run.pageUrls.has(referrer)) return true;
      const url = comparableUrl(download?.finalUrl || download?.url);
      return Boolean(url && run.pageUrls.has(url));
    }

    async function finishDownload(run, state, message) {
      if (!run || run.finished) return;
      run.finished = true;
      lifecycle.removeDownload(run.downloadId);
      lifecycle.remove(run);
      await sendProgress(run, state, message);
    }

    async function invokeRunner(run) {
      if (run.finished || run.executing) return;
      run.executing = true;
      run.spotifyPopupClosed = false;
      run.instagramPopupClosed = false;
      run.spotifyPopupSeen = false;
      run.popupCandidates.clear();
      try {
        const tab = await browser.tabs.get(run.rootTabId);
        rememberPage(run, tab.url);
        // Firefox can report a transient about:blank (or another intermediate
        // document) as complete while the requested Hypeddit page is still
        // navigating. Keep the run in its opening phase and wait for the next
        // supported completion event instead of treating that as a redirect.
        if (!isHypedditUrl(tab.url)) return;
        run.phase = "waiting-for-download";
        await sendProgress(run, "processing", "Activating Hypeddit's final Download control…");
        const settings = await globalThis.ExtensionSettings.readSettings(browser);
        await browser.scripting.executeScript({ target: { tabId: run.rootTabId }, files: ["settings.js", "hypeddit-download-runner.js"] });
        const results = await browser.scripting.executeScript({
          target: { tabId: run.rootTabId },
          func: (options) => globalThis.HypedditDownloadRunner.run(options),
          args: [{ spotifyCompleted: run.spotifyCompleted, instagramCompleted: run.instagramCompleted, gateName: typeof settings.gateName === "string" ? settings.gateName : "", gateEmail: typeof settings.gateEmail === "string" ? settings.gateEmail : "" }]
        });
        if (run.phase === "downloading" || run.finished) return;
        const mainFrameResult = results.find((entry) => entry.frameId === 0) || results[0];
        if (mainFrameResult?.error) throw new Error(mainFrameResult.error?.message || String(mainFrameResult.error));
        if (mainFrameResult?.result?.phase === "settings-required") {
          throw new Error("Enter your name and email in Hypeddit settings, save them, and retry.");
        }
        if (mainFrameResult?.result?.phase === "instagram-opening") {
          run.phase = "instagram-opening";
          run.instagramUrl = instagramDestination(mainFrameResult.result.instagramUrl);
          if (!run.instagramPopupClosed) waitForPopup(run, "Instagram");
          for (const tabId of run.instagramCandidates) {
            try {
              const candidate = await browser.tabs.get(tabId);
              if (instagramDestination(candidate.url) === run.instagramUrl && run.instagramUrl) void closeInstagramPopup(run, tabId);
            } catch (_) { /* popup may have closed */ }
          }
          await sendProgress(run, "processing", "Opening Instagram gate…");
          return;
        }
        if (mainFrameResult?.result?.phase === "spotify-verification") {
          run.phase = "spotify-verification";
          if (!run.spotifyPopupSeen && !run.spotifyPopupClosed && run.popupCandidates.size === 0) waitForPopup(run, "Spotify");
          await sendProgress(run, "spotify-verification", "Complete Spotify verification in the popup. The Hypeddit tab remains open.");
          return;
        }
        if (mainFrameResult?.result?.phase !== "clicked") {
          throw new Error("Hypeddit automation returned an invalid response.");
        }
        run.finalClicked = true;
        if (run.destinationReady && !isDropboxUrl(run.destinationUrl)) void finishLink(run, run.destinationUrl);
      } catch (error) {
        if (!run.dropboxStarted && !isDropboxUrl(run.destinationUrl) && run.phase !== "downloading") await fail(run, error);
      } finally {
        run.executing = false;
        if (run.spotifyPopupClosed && run.phase === "spotify-verification" && !run.finished) {
          run.phase = "resuming";
          void invokeRunner(run);
        }
        if (run.instagramPopupClosed && run.phase === "instagram-opening" && !run.finished) {
          run.phase = "resuming";
          void invokeRunner(run);
        }
      }
    }

    async function invokeDropbox(run, tabId) {
      if (run.finished || run.dropboxStarted || run.phase !== "waiting-for-download") return;
      run.dropboxStarted = true;
      try {
        const tab = await browser.tabs.get(tabId);
        if (!isDropboxUrl(tab.url)) throw new Error("Dropbox opened an unsupported page.");
        rememberPage(run, tab.url);
        await sendProgress(run, "processing", "Starting the Dropbox download…");
        await browser.scripting.executeScript({ target: { tabId }, files: ["dropbox-download-runner.js"] });
        const results = await browser.scripting.executeScript({ target: { tabId }, func: () => globalThis.DropboxDownloadRunner.run() });
        const result = results.find((entry) => entry.frameId === 0) || results[0];
        if (result?.error) throw new Error(result.error.message || String(result.error));
        if (result?.result?.phase !== "clicked") throw new Error("Dropbox automation returned an invalid response.");
      } catch (error) {
        if (run.phase !== "downloading" && !run.finished) await fail(run, error);
      }
    }

    async function open(run) {
      await sendProgress(run, "opening", `Opening ${run.service} in a muted background tab…`);
      try {
        const tab = await browser.tabs.create({ url: run.url, active: false });
        if (run.finished) { await browser.tabs.remove(tab.id).catch(() => {}); return; }
        run.rootTabId = tab.id;
        await ownTab(run, tab);
        if (run.finished) return;
        if (tab.status === "complete") {
          if (run.service === "Dropbox" && isDropboxUrl(tab.url)) { run.phase = "waiting-for-download"; void invokeDropbox(run, tab.id); }
          else if (isHypedditUrl(tab.url)) void invokeRunner(run);
        }
      } catch (error) {
        await fail(run, error);
      }
    }

    async function start(message, service = "Hypeddit") {
      const runId = typeof message?.runId === "string" ? message.runId : "";
      if (!runId) throw new Error(`The ${service} download request is missing its report item.`);
      if (!(service === "Dropbox" ? isDropboxUrl(message?.url) : isHypedditUrl(message?.url))) throw new Error(`The requested ${service} URL is not supported.`);
      const run = {
        runId,
        service,
        dropboxStarted: false,
        url: message.url,
        phase: "queued",
        rootTabId: null,
        tabIds: new Set(),
        pageUrls: new Set([comparableUrl(message.url)]),
        executing: false,
        finished: false,
        closing: false,
        spotifyPopupIds: new Set(),
        spotifyPopupClosed: false,
        spotifyCompleted: 0,
        instagramPopupClosed: false,
        instagramCompleted: 0,
        finalClicked: false,
        destinationUrl: "",
        destinationReady: false,
        instagramUrl: "",
        instagramCandidates: new Set(),
        popupCandidates: new Set(),
        spotifyPopupSeen: false,
        downloadId: null,
        filename: ""
      };
      if (!lifecycle.register(run, { open, onTimeout: (expired) => fail(expired, new Error("Download automation timed out after 30 seconds.")) })) return { started: false, duplicate: true };
      await sendProgress(run, "queued", `Queued for ${service} download.`);
      void pump();
      return { started: true, queued: !lifecycle.isActive(run) };
    }

    async function onTabCreated(tab) {
      const activeRun = lifecycle.active();
      if (activeRun && (activeRun.executing || activeRun.phase === "instagram-opening" || activeRun.phase === "spotify-verification") && Number.isInteger(tab?.id) && tab.id !== activeRun.rootTabId) {
        activeRun.instagramCandidates.add(tab.id);
        if (/^(?:[^.]+\.)*spotify\.com$/i.test(hostnameOf(tab.url))) {
          activeRun.spotifyPopupSeen = true;
          if (activeRun.phase === "spotify-verification") clearPopupTimer(activeRun);
        }
        if (activeRun.instagramUrl && instagramDestination(tab.url) === activeRun.instagramUrl) void closeInstagramPopup(activeRun, tab.id);
      }
      const run = lifecycle.getTab(tab?.openerTabId);
      if (!run || run.finished) return;
      if (tab.openerTabId === run.rootTabId && (run.executing || run.phase === "spotify-verification")) {
        run.popupCandidates.add(tab.id);
        if (run.phase === "spotify-verification") { run.spotifyPopupSeen = true; clearPopupTimer(run); }
      }
      await ownTab(run, tab);
      if (/^(?:www\.)?instagram\.com$/i.test(hostnameOf(tab.url))) void closeInstagramPopup(run, tab.id);
      if (tab.status === "complete" && isDropboxUrl(tab.url) && run.phase === "waiting-for-download") void invokeDropbox(run, tab.id);
    }

    async function closeInstagramPopup(run, tabId) {
      if (run.instagramPopupClosed || !run.executing && run.phase !== "instagram-opening") return;
      run.instagramPopupClosed = true;
      clearPopupTimer(run);
      run.instagramCompleted += 1;
      run.instagramUrl = "";
      run.instagramCandidates.clear();
      try { await browser.tabs.remove(tabId); } catch (_) { /* already closed */ }
      if (run.phase === "instagram-opening" && !run.executing && !run.finished) {
        run.phase = "resuming";
        void invokeRunner(run);
      }
    }

    function onSpotifyCallback(details) {
      const run = lifecycle.active();
      if (!run || run.finished || !["waiting-for-download", "spotify-verification"].includes(run.phase)) return;
      if (!Number.isInteger(details.tabId) || details.tabId < 0 || details.tabId === run.rootTabId) return;
      try {
        const url = new URL(details.url);
        if (!/^(?:www\.)?hypeddit\.com$/i.test(url.hostname) || url.pathname !== "/spotify_callback") return;
      } catch (_) { return; }
      run.spotifyPopupSeen = true;
      clearPopupTimer(run);
      run.spotifyPopupIds.add(details.tabId);
      lifecycle.addTab(run, details.tabId);
    }

    function onTabUpdated(tabId, changeInfo, tab) {
      const activeRun = lifecycle.active();
      const currentUrl = changeInfo?.url || tab?.url || "";
      if (activeRun?.instagramCandidates.has(tabId) && /^(?:[^.]+\.)*spotify\.com$/i.test(hostnameOf(currentUrl))) {
        activeRun.spotifyPopupSeen = true;
        if (activeRun.phase === "spotify-verification") clearPopupTimer(activeRun);
      }
      if (activeRun?.instagramCandidates.has(tabId) && activeRun.instagramUrl && instagramDestination(currentUrl) === activeRun.instagramUrl) {
        void closeInstagramPopup(activeRun, tabId);
      }
      const run = lifecycle.getTab(tabId);
      if (!run || run.finished) return;
      if (tabId !== run.rootTabId && /^(?:www\.)?instagram\.com$/i.test(hostnameOf(currentUrl))) void closeInstagramPopup(run, tabId);
      if (tabId === run.rootTabId && run.phase === "waiting-for-download" && changeInfo?.url && /^https?:\/\//i.test(currentUrl) && comparableUrl(currentUrl) !== comparableUrl(run.url)) {
        run.destinationUrl = currentUrl;
        run.destinationReady = false;
      }
      if (tabId === run.rootTabId && run.phase === "waiting-for-download" && run.destinationUrl && changeInfo?.status === "complete") {
        run.destinationReady = true;
        if (run.finalClicked && !isDropboxUrl(currentUrl)) void finishLink(run, run.destinationUrl);
      }
      rememberPage(run, currentUrl);
      if (changeInfo?.status === "complete" && isDropboxUrl(currentUrl) && (run.phase === "waiting-for-download" || (run.phase === "opening" && run.service === "Dropbox"))) {
        if (run.phase === "opening") run.phase = "waiting-for-download";
        void invokeDropbox(run, tabId);
      }
      if (tabId === run.rootTabId && run.phase === "opening" && changeInfo?.status === "complete" && isHypedditUrl(currentUrl)) {
        void invokeRunner(run);
      }
    }

    function onTabRemoved(tabId) {
      const run = lifecycle.getTab(tabId);
      if (!run) return;
      lifecycle.removeTab(tabId);
      if (!run.closing && run.spotifyPopupIds.delete(tabId)) {
        run.spotifyPopupClosed = true;
        run.spotifyCompleted += 1;
        if (run.phase === "spotify-verification" && !run.executing) {
          run.phase = "resuming";
          void invokeRunner(run);
        }
      }
      if (!run.closing && tabId === run.rootTabId && run.phase !== "downloading") {
        void fail(run, new Error("Download tab was closed prematurely."));
      }
    }

    async function finishLink(run, url) {
      if (run.finished || run.phase !== "waiting-for-download") return;
      run.finished = true;
      clearPopupTimer(run);
      releaseActive(run);
      lifecycle.remove(run);
      lifecycle.removeTab(run.rootTabId);
      await closeOwnedTabs(run);
      await sendProgress(run, "finished", url);
      void pump();
    }

    async function onDownloadCreated(download) {
      const run = lifecycle.active();
      if (!downloadMatches(run, download)) return false;
      clearPopupTimer(run);
      run.phase = "downloading";
      lifecycle.addDownload(run, download);
      releaseActive(run);
      await closeOwnedTabs(run);
      await sendProgress(run, "downloading", run.filename || "Firefox is downloading the file…");
      if (download.state === "complete") await finishDownload(run, "finished", run.filename || "Download complete.");
      else if (download.error) await finishDownload(run, "failed", download.error);
      void pump();
      return true;
    }

    function onDownloadChanged(delta) {
      return lifecycle.onDownloadChanged(delta, finishDownload);
    }

    return Object.freeze({
      start,
      startDropbox: (message) => start(message, "Dropbox"),
      onTabCreated,
      onSpotifyCallback,
      onTabUpdated,
      onTabRemoved,
      onDownloadCreated,
      onDownloadChanged,
      isHypedditUrl
    });
  }

  globalThis.HypedditDownloadManager = Object.freeze({ create, isHypedditUrl });
})();
