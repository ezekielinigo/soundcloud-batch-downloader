(() => {
  const DEFAULT_GATE_NAME = "batman";
  const DEFAULT_GATE_EMAIL = "batman@gmail.com";
  const DEFAULT_GATE_COMMENT = "heart!";
const SETTINGS_KEY = "settings";
const LOCAL_DEFAULT_SETTINGS_FILE = "default-settings.local.json";
const DEFAULT_SETTINGS = Object.freeze({
  gateEmail: "",
  gateName: "",
  gateComment: "",
  bandcampEmail: "",
  bandcampFileType: "mp3-v0",
  autoCloseTabs: false,
  tabTimeout: 30000
});
const BANDCAMP_FILE_TYPES = new Set([
  "mp3-v0", "mp3-320", "flac", "aac", "ogg-vorbis", "alac", "wav", "aiff"
]);
function normalizedSettings(value) {
  const source = value && typeof value === "object" ? value : {};
  const timeout = Number.isInteger(source.tabTimeout) && source.tabTimeout >= 0
    ? source.tabTimeout
    : DEFAULT_SETTINGS.tabTimeout;
  return {
    gateEmail: typeof source.gateEmail === "string" ? source.gateEmail : DEFAULT_SETTINGS.gateEmail,
    gateName: typeof source.gateName === "string" ? source.gateName : DEFAULT_SETTINGS.gateName,
    gateComment: typeof source.gateComment === "string" ? source.gateComment : DEFAULT_SETTINGS.gateComment,
    bandcampEmail: typeof source.bandcampEmail === "string" ? source.bandcampEmail : DEFAULT_SETTINGS.bandcampEmail,
    bandcampFileType: BANDCAMP_FILE_TYPES.has(source.bandcampFileType)
      ? source.bandcampFileType
      : DEFAULT_SETTINGS.bandcampFileType,
    autoCloseTabs: source.autoCloseTabs === true,
    tabTimeout: timeout
  };
}

async function localDefaultSettings(browser) {
  try {
    const response = await fetch(browser.runtime.getURL(LOCAL_DEFAULT_SETTINGS_FILE), { cache: "no-store" });
    if (!response.ok) return DEFAULT_SETTINGS;
    return normalizedSettings(await response.json());
  } catch (_) {
    return DEFAULT_SETTINGS;
  }
}

  async function readSettings(browser) {
    const stored = await browser.storage.local.get(SETTINGS_KEY);
    return stored[SETTINGS_KEY] && typeof stored[SETTINGS_KEY] === "object"
      ? normalizedSettings(stored[SETTINGS_KEY]) : localDefaultSettings(browser);
  }
  globalThis.ExtensionSettings = Object.freeze({ SETTINGS_KEY, DEFAULT_SETTINGS, DEFAULT_GATE_NAME, DEFAULT_GATE_EMAIL, DEFAULT_GATE_COMMENT, normalizedSettings, localDefaultSettings, readSettings });
})();
