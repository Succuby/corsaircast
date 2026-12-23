/** The same commands the Windows and Android apps answer, done by the browser itself. */
import { emit } from "../bridge";
import type { Loaded } from "../data";
import { type Catalog, download, type Stream } from "./catalog.ts";
import { probe } from "./checker.ts";
import * as player from "./player.ts";
import { type Check, read, Results, saveSetting, setting, SLOW_MS, write } from "./store.ts";

const CATALOG_MAX_AGE = 24 * 3600_000;
const WORKERS = 24;
/** While a channel plays, most workers rest so the picture gets the bandwidth. */
const WORKERS_WHILE_PLAYING = 4;
const PER_SITE = 4;

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
let catalog: Catalog | undefined;
let results = new Results();
let refreshing = false;
let playing = false;
let offline = false;
let attempts: Stream[] = [];

/** Checking everything costs about 0.6 GB. iPhones don't say if they are on mobile data, so any phone asks first. */
const link = (navigator as { connection?: EventTarget & { type?: string; saveData?: boolean } }).connection;
let allowed = false;
const isMetered = () => !allowed && Boolean(link?.saveData || link?.type === "cellular"
  || ((!link?.type || link.type === "unknown") && matchMedia("(hover: none) and (pointer: coarse)").matches));
let metered = isMetered();
const sendStatus = (changed: [string, number][]) => emit("status", { changed, offline, metered });
const applyMetered = () => { metered = isMetered(); sendStatus([]); };
link?.addEventListener("change", applyMetered);

const favourites = () => setting<string[]>("favourites", []);
const history = () => setting<Record<string, number>>("history", {});
const chosen = () => setting<string[]>("languages", []);

/* ---- checking ---- */
let waiting: string[] = [];
const busy = new Set<string>();
const sites = new Map<string, number>();
let done: [string, number | null][] = [];

function next(): string | undefined {
  if (!waiting.length) waiting = results.due(Date.now(), 300, chosen(), new Set(favourites()), busy);
  // Skip past servers that are already being asked enough, so one slow site can't hold everyone up.
  const n = waiting.findIndex((u) => (sites.get(new URL(u).host) ?? 0) < PER_SITE);
  return n < 0 ? undefined : waiting.splice(n, 1)[0];
}

async function worker(n: number) {
  await sleep(300 + 40 * n);
  for (;;) {
    if (document.hidden || offline || metered || (playing && n >= WORKERS_WHILE_PLAYING)) { await sleep(1000); continue; }
    const url = next();
    if (!url) { await sleep(waiting.length ? 500 : 20_000); continue; }
    const site = new URL(url).host;
    busy.add(url);
    sites.set(site, (sites.get(site) ?? 0) + 1);
    const ms = await probe(url);
    sites.set(site, sites.get(site)! - 1);
    done.push([url, ms]);
  }
}

const online = () => fetch("https://iptv-org.github.io/api/categories.json", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(8000) })
  .then(() => true, () => false);

async function writer() {
  let saved = Date.now();
  for (;;) {
    await sleep(1000);
    const batch = done;
    done = [];
    if (batch.length) {
      // If nothing works at all, suspect our own connection before blaming channels.
      if (batch.length >= 3 && batch.every(([, ms]) => ms === null) && !(await online())) {
        offline = true;
        sendStatus([]);
        while (!(await online())) await sleep(10_000);
        // Results from checks that were running during the outage don't count.
        batch.push(...done);
        done = [];
        offline = false;
        sendStatus([]);
      } else sendStatus(results.record(batch, Date.now()));
      for (const [url] of batch) busy.delete(url);
      dirty = true;
    }
    if (dirty && Date.now() - saved > 10_000) { saved = Date.now(); save(); }
  }
}
let dirty = false;
const save = () => { if (dirty) { dirty = false; write("checks", results.checks); } };
document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });

/* ---- channel list ---- */
async function refresh(): Promise<boolean> {
  if (refreshing) return true;
  refreshing = true;
  let problem: string | null = null;
  try {
    catalog = await download();
    results.store(catalog);
    waiting = [];
    write("catalog", catalog);
  } catch (e) { problem = (e as Error).message; }
  refreshing = false;
  emit("catalog", problem);
  return problem === null;
}
async function keepFresh() {
  for (;;) {
    const fresh = catalog && Date.now() - catalog.at < CATALOG_MAX_AGE;
    if (fresh || document.hidden) await sleep(fresh ? 600_000 : 1000);
    else if (!(await refresh())) await sleep(60_000);
  }
}

const ready = (async () => {
  const [c, checks] = await Promise.all([read<Catalog>("catalog"), read<Map<string, Check>>("checks")]);
  results = new Results(checks);
  if (c) { catalog = c; results.store(c); }
  player.volume(setting("volume", 70));
  for (let n = 0; n < WORKERS; n++) worker(n);
  writer();
  keepFresh();
})();

/* ---- commands ---- */
function load(): Loaded {
  const starred = new Set(favourites());
  const seen = history();
  return {
    items: (catalog?.channels ?? []).map((c) => ({
      ...c,
      quality: Math.max(0, ...(results.byKey.get(c.key) ?? []).map((s) => s.quality)),
      status: results.status(c.key),
      favourite: starred.has(c.key),
      watched: seen[c.key] ?? null,
      order: 0,
    })),
    languages: catalog?.languages ?? {},
    countries: catalog?.countries ?? {},
    chosen: chosen(),
    volume: setting("volume", 70),
    offline,
    metered,
  };
}

function play(key: string, attempt: number): number {
  if (attempt === 0 || attempts[0]?.key !== key) {
    attempts = results.playable(key);
    const newest = Object.entries({ ...history(), [key]: Date.now() / 1000 }).sort((a, b) => b[1] - a[1]).slice(0, 100);
    saveSetting("history", Object.fromEntries(newest));
  }
  const s = attempts[attempt];
  if (!s) throw "This channel sends its video in a way browsers are not allowed to open.";
  playing = true;
  player.play(s.url);
  return attempts.length;
}

const commands: Record<string, (a: any) => unknown> = {
  load,
  refresh: () => { refresh(); },
  allow_mobile_data: () => { allowed = true; applyMetered(); },
  set_languages: (a) => { saveSetting("languages", a.languages); waiting = []; },
  set_favourite: (a) => saveSetting("favourites", [...favourites().filter((k) => k !== a.key), ...(a.on ? [a.key] : [])]),
  play: (a) => play(a.key, a.attempt),
  // Tuning in takes longer than a check, so it never counts as slow.
  report: (a) => {
    const s = attempts[a.attempt];
    if (s && !offline) { sendStatus(results.record([[s.url, a.ms === null ? null : Math.min(a.ms, SLOW_MS)]], Date.now())); dirty = true; }
  },
  stop: () => { playing = false; player.stop(); },
  set_volume: (a) => { saveSetting("volume", a.volume); player.volume(a.volume); },
  set_mute: (a) => player.mute(a.muted),
  set_fullscreen: (a) => player.fullscreen(a.on),
  player_status: () => player.status(),
};

export async function command(name: string, args: Record<string, unknown>): Promise<unknown> {
  await ready;
  return commands[name](args);
}
