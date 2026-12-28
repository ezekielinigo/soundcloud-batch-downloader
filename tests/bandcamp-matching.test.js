const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "track-inspector.js"), "utf8");
const albumUrl = "https://sonikku.bandcamp.com/album/bootleg-remix-compilation";
const trackUrl = "https://sonikku.bandcamp.com/track/heidi-montag-ill-do-it-sonikku-remix";
const decode = (s) => s.replace(/&#39;|&#x27;/gi, "'").replace(/&amp;/g, "&");

function albumPage(titles) {
  return titles.map(([title, slug], i) => `<a href="/track/${slug || `song-${i}`}"><span class="track-title">${title}</span></a>`).join("\n");
}

async function inspect(title, albumHtml) {
  const requests = [];
  class DOMParser {
    parseFromString(html) {
      const anchors = [...html.matchAll(/<a\s+href="([^\"]*\/track\/[^\"]*)"[^>]*>\s*<span class="track-title">([^<]+)<\/span>\s*<\/a>/g)].map((match) => ({
        getAttribute: () => match[1],
        querySelector: () => ({ textContent: decode(match[2]) }),
        textContent: decode(match[2])
      }));
      return { body: { textContent: html }, querySelectorAll: () => anchors, querySelector: () => null };
    }
  }
  const fetch = async (url) => {
    requests.push(url);
    return { ok: true, url, text: async () => url === albumUrl ? albumHtml : "name your price" };
  };
  const context = { URL, DOMParser, fetch };
  vm.runInNewContext(source, context);
  const [result] = await context.TrackInspector.inspectTracks([{ title, url: "https://soundcloud.com/a/b", soundcloudMetadata: { purchase_url: albumUrl } }]);
  return { log: result.logs[0], requests };
}

// Album track title and URL are taken from the supplied Bandcamp fixture.
const albumFixture = albumPage([["Heidi Montag I&#39;ll Do It SONIKKU Remix", "heidi-montag-ill-do-it-sonikku-remix"]]);
test("finds the supplied reordered title from the Bandcamp album fixture", async () => {
  const { log, requests } = await inspect("I'll Do It - (SONIKKU Club Mix) Heidi Montag", albumFixture);
  assert.equal(log.label, "Bandcamp (free)");
  assert.equal(log.url, trackUrl);
  assert.deepEqual(requests, [albumUrl, trackUrl]);
});

test("does not choose between generic and extended versions of a remix", async () => {
  const { log, requests } = await inspect("Artist Song (DJ Remix)", albumPage([
    ["Artist Song DJ Remix"], ["Artist Song DJ Extended Remix"]
  ]));
  assert.equal(log.label, "Bandcamp (no track match)");
  assert.deepEqual(requests, [albumUrl]);
});

test("does not choose between near-identical titles by different remixers", async () => {
  const { log } = await inspect("Artist Song (DJ Remix)", albumPage([
    ["Artist Song DJ Alpha Remix"], ["Artist Song DJ Beta Remix"]
  ]));
  assert.equal(log.label, "Bandcamp (no track match)");
});

test("rejects different and missing versions or remixers", async () => {
  for (const [title, candidate] of [
    ["Artist Song (DJ Alpha Remix)", "Artist Song DJ Beta Remix"],
    ["Artist Song (Live)", "Artist Song Instrumental"],
    ["Artist Song (DJ Remix)", "Artist Song DJ"],
    ["Artist Song (Radio Edit)", "Artist Song Extended Remix"]
  ]) {
    const { log } = await inspect(title, albumPage([[candidate]]));
    assert.equal(log.label, "Bandcamp (no track match)", `${title} / ${candidate}`);
  }
});

test("normalizes punctuation, accents, apostrophes, and ampersands", async () => {
  const { log } = await inspect("Beyoncé & Friends - Don't Go (Live)", albumPage([["Friends and Beyonce: Dont Go [Live]"]]));
  assert.equal(log.label, "Bandcamp (free)");
});

test("accepts a clearly identified matching version among incompatible versions", async () => {
  const { log } = await inspect("Artist Song DJ (Club Mix)", albumPage([
    ["Artist Song DJ Club Mix", "club"], ["Artist Song DJ Radio Edit", "radio"]
  ]));
  assert.equal(log.url, "https://sonikku.bandcamp.com/track/club");
});
