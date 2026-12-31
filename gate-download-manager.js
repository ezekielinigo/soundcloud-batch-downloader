(() => {
  // Adapters retain their site-specific gate and popup state machines. The
  // coordinator owns browser-event dispatch and common timeout defaults.
  function create(browser, { deadlineTimeoutMs = 30000, popupOpenTimeoutMs = 5000 } = {}) {
    const lifecycle = globalThis.GateRunLifecycle.create({ deadlineTimeoutMs, popupOpenTimeoutMs });
    const adapters = {
      hypeddit: globalThis.HypedditDownloadManager.create(browser, { timeoutMs: deadlineTimeoutMs, popupOpenTimeoutMs, lifecycle }),
      droploud: globalThis.DroploudDownloadManager.create(browser, { deadlineTimeoutMs, popupOpenTimeoutMs, lifecycle }),
      gaterush: globalThis.GaterushDownloadManager.create(browser, { deadlineTimeoutMs, popupOpenTimeoutMs, lifecycle })
    };
    const broadcast = (method, ...args) => {
      for (const adapter of Object.values(adapters)) {
        if (typeof adapter[method] === "function") void adapter[method](...args);
      }
    };
    return Object.freeze({
      start: (service, message) => service === "dropbox" ? adapters.hypeddit.startDropbox(message) : adapters[service].start(message),
      onMessage: (service, message, sender) => adapters[service].onMessage(message, sender),
      onTabCreated: (tab) => broadcast("onTabCreated", tab),
      onTabUpdated: (...args) => broadcast("onTabUpdated", ...args),
      onTabRemoved: (tabId) => broadcast("onTabRemoved", tabId),
      onDownloadCreated: (download) => broadcast("onDownloadCreated", download),
      onDownloadChanged: (delta) => broadcast("onDownloadChanged", delta),
      onSpotifyCallback: (details) => adapters.hypeddit.onSpotifyCallback(details)
    });
  }
  globalThis.GateDownloadManager = Object.freeze({ create });
})();
