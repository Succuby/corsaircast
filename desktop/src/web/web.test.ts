import assert from "node:assert/strict";
import test from "node:test";
import { type Catalog, genres, isPublicUrl, join, type Lists } from "./catalog.ts";
import { isPlaylist, parsePlaylist } from "./checker.ts";
import { APP_ONLY, DEAD, LIVE, Results, SLOW, UNCHECKED } from "./store.ts";

const HOUR = 3600_000;
const channel = (id: string, more = {}) => ({ id, name: id, country: "QA", categories: ["news"], is_nsfw: false, ...more });
const stream = (ch: string | null, feed: string | null, url: string, more = {}) => ({ channel: ch, feed, url, quality: null, referrer: null, ...more });
const sample: Lists = {
  channels: [channel("AJ.qa"), channel("Bad.us", { is_nsfw: true }), channel("Blocked.us")],
  streams: [
    stream("AJ.qa", "Arabic", "https://a.example/1.m3u8", { quality: "1080p" }),
    stream("AJ.qa", "English", "https://a.example/2.m3u8", { quality: "720p" }),
    stream("AJ.qa", "SD", "http://a.example/3.m3u8", { quality: "576i" }),
    stream("AJ.qa", "SD", "http://a.example:8080/3.m3u8"),
    stream("AJ.qa", "SD", "https://a.example/ref.m3u8", { referrer: "https://x.example/" }),
    stream("AJ.qa", "SD", "http://192.168.1.1/admin"),
    stream("Bad.us", null, "https://a.example/4.m3u8"),
    stream("Blocked.us", null, "https://a.example/5.m3u8"),
    stream(null, null, "https://a.example/6.m3u8"),
  ],
  feeds: [
    { channel: "AJ.qa", id: "Arabic", name: "Arabic", is_main: true, languages: ["ara"] },
    { channel: "AJ.qa", id: "English", name: "English", is_main: false, languages: ["eng"] },
    { channel: "AJ.qa", id: "SD", name: "SD", is_main: false, languages: ["ara"] },
  ],
  logos: [
    { channel: "AJ.qa", feed: null, in_use: false, width: 900, url: "https://l.example/old.png" },
    { channel: "AJ.qa", feed: null, in_use: true, width: 100, url: "https://l.example/new.png" },
  ],
  blocklist: [{ channel: "Blocked.us" }],
};

test("joins feeds, drops adult, blocked, unlinked and private", () => {
  const c = join(sample);
  assert.deepEqual(c.channels.map((x) => [x.key, x.languages]), [["AJ.qa", ["ara"]], ["AJ.qa@English", ["eng"]]]);
  assert.equal(c.channels[0].logo, "https://l.example/new.png");
  assert.deepEqual(c.streams.map((s) => [s.url, s.quality, s.app]), [
    ["https://a.example/1.m3u8", 1080, false], ["https://a.example/2.m3u8", 720, false],
    ["https://a.example/3.m3u8", 576, false], ["http://a.example:8080/3.m3u8", 0, true], ["https://a.example/ref.m3u8", 0, true],
  ]);
});

test("genre rules", () => {
  assert.deepEqual(genres("SYFY", ["series"]), ["scifi", "drama"]);
  assert.deepEqual(genres("X", ["kids", "animation"]), ["kids"]);
  assert.deepEqual(genres("X", ["constructor"]), ["other"]);
});

test("only public addresses", () => {
  for (const [u, ok] of [["https://example.com/a", true], ["http://45.186.106.147:8880/x", true], ["http://192.168.1.1/", false],
    ["http://2130706433/", false], ["http://localhost/", false], ["http://router.lan/", false], ["http://[::1]/", false],
    ["http://[::ffff:10.0.0.1]/", false], ["https://[2606:4700::1]/", true], ["rtmp://example.com/x", false], ["nonsense", false]] as const)
    assert.equal(isPublicUrl(u), ok, u);
});

test("playlists", () => {
  const h264 = (c: string) => c.startsWith("avc1");
  assert.deepEqual(parsePlaylist("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/a.m3u8\n"), { next: "low/a.m3u8" });
  assert.deepEqual(parsePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:CODECS="hvc1.1"\nh.m3u8\n#EXT-X-STREAM-INF:CODECS="avc1.4d,mp4a"\na.m3u8', h264), { next: "a.m3u8" });
  assert.deepEqual(parsePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:CODECS="hvc1.1"\nh.m3u8', h264), { segment: undefined });
  assert.deepEqual(parsePlaylist("#EXTM3U\r\n#EXTINF:6,\r\n1.ts\r\n#EXTINF:6,\r\n2.ts\r\n"), { segment: "2.ts" });
  assert.deepEqual(parsePlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"\n1.ts'), {});
  assert.ok(isPlaylist(new TextEncoder().encode("\uFEFF#EXTM3U\n")));
});

test("check order, repeats and status", () => {
  const c: Catalog = { at: 0, languages: {}, countries: {}, channels: [], streams: [] };
  for (const [key, l] of [["a", "eng"], ["b", "ron"], ["c", "fra"]]) {
    c.channels.push({ key, name: key, country: null, languages: [l], genres: [], logo: null });
    for (const n of [1, 2]) c.streams.push({ url: `https://${key}.example/${n}`, key, quality: 360 * n, app: false });
  }
  c.streams.push({ url: "http://d.example:80/1", key: "d", quality: 0, app: true });
  const r = new Results();
  r.store(c);
  const due = (now: number) => r.due(now, 9, ["ron"], new Set(["c"]), new Set());
  assert.deepEqual(due(0).map((u) => u[8]), ["c", "c", "b", "b", "a", "a"]);
  assert.equal(r.status("d"), APP_ONLY);
  assert.equal(r.status("a"), UNCHECKED);

  const t = 1e9;
  assert.deepEqual(r.record([["https://a.example/1", 9000], ["https://a.example/2", null]], t), [["a", SLOW]]);
  assert.equal(due(t + 1).length, 4);
  assert.equal(due(t + 2 * HOUR).length, 5); // failed once: soon
  assert.equal(due(t + 24 * HOUR).length, 6); // was live: later
  assert.equal(r.playable("a")[0].url, "https://a.example/1");
  assert.deepEqual(r.record([["https://b.example/1", null], ["https://b.example/2", null]], t), [["b", DEAD]]);
  assert.deepEqual(r.record([["https://b.example/2", 100]], t), [["b", LIVE]]);

  r.store({ ...c, streams: c.streams.filter((s) => s.key !== "a") });
  assert.equal(r.checks.has("https://a.example/1"), false);
});
