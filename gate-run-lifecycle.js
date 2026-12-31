(() => {
  const filename = (download) => (typeof download?.filename === "string" ? download.filename : "").split(/[\\/]/).pop() || "";

  // The lifecycle owns resources common to all gate adapters. Adapters decide
  // which URLs and popups belong to a run and how their site reaches a result.
  function create({ deadlineTimeoutMs = 30000, popupOpenTimeoutMs = 5000 } = {}) {
    const queue = [];
    const runsById = new Map();
    const runsByTab = new Map();
    const runsByDownload = new Map();
    const metadata = new WeakMap();
    let active = null;

    function pump() {
      if (active || !queue.length) return;
      const run = queue.shift();
      const info = metadata.get(run);
      active = run;
      run.phase = "opening";
      info.deadline = setTimeout(() => { void info.onTimeout(run); }, deadlineTimeoutMs);
      void info.open(run);
    }

    function clearDeadline(run) {
      const info = metadata.get(run);
      if (info) { clearTimeout(info.deadline); info.deadline = null; }
    }

    function adapter(owner) {
      const owned = (run) => run && metadata.get(run)?.owner === owner ? run : null;
      return Object.freeze({
        register(run, { open, onTimeout }) {
          if (runsById.has(run.runId)) return false;
          metadata.set(run, { owner, open, onTimeout, deadline: null });
          runsById.set(run.runId, run);
          queue.push(run);
          return true;
        },
        pump,
        active: () => owned(active),
        isActive: (run) => active === run,
        clearDeadline,
        release(run) {
          clearDeadline(run);
          if (active === run) active = null;
        },
        remove(run) {
          const index = queue.indexOf(run);
          if (index >= 0) queue.splice(index, 1);
          if (runsById.get(run.runId) === run) runsById.delete(run.runId);
        },
        addTab(run, tabId) {
          if (!run.tabIds) run.tabIds = new Set();
          run.tabIds.add(tabId);
          runsByTab.set(tabId, run);
        },
        getTab: (tabId) => owned(runsByTab.get(tabId)),
        removeTab(tabId) {
          const run = owned(runsByTab.get(tabId));
          if (!run) return;
          run.tabIds?.delete(tabId);
          runsByTab.delete(tabId);
        },
        async closeOwnedTabs(browser, run) {
          run.closing = true;
          const ids = [...(run.tabIds || [])];
          for (const tabId of ids) {
            if (runsByTab.get(tabId) === run) runsByTab.delete(tabId);
          }
          run.tabIds?.clear();
          await Promise.all(ids.map((tabId) => browser.tabs.remove(tabId).catch(() => {})));
        },
        addDownload(run, download) {
          run.filename = filename(download);
          run.downloadId = download.id;
          runsByDownload.set(download.id, run);
        },
        removeDownload(downloadId) { if (owned(runsByDownload.get(downloadId))) runsByDownload.delete(downloadId); },
        async onDownloadChanged(delta, finish) {
          const run = owned(runsByDownload.get(delta?.id));
          if (!run || run.finished) return false;
          if (delta.filename?.current) run.filename = filename({ filename: delta.filename.current });
          if (delta.state?.current === "complete") await finish(run, "finished", run.filename || "Download complete.");
          else if (delta.state?.current === "interrupted" || delta.error?.current) await finish(run, "failed", delta.error?.current || `The ${run.service} download was interrupted.`);
          else return false;
          return true;
        },
        startPopupTimer(holder, callback) {
          clearTimeout(holder.popupOpenTimer);
          holder.popupOpenTimer = setTimeout(callback, popupOpenTimeoutMs);
        },
        clearPopupTimer(holder) {
          if (!holder) return;
          clearTimeout(holder.popupOpenTimer);
          holder.popupOpenTimer = null;
        }
      });
    }
    return Object.freeze({ adapter });
  }

  globalThis.GateRunLifecycle = Object.freeze({ create });
})();
