/** What the visitor's browser remembers. Same rules as db.rs. Nothing is sent anywhere. */
import type { Catalog, Stream } from "./catalog.ts";

export const APP_ONLY = 0;
export const DEAD = 1;
export const UNCHECKED = 2;
export const SLOW = 3;
export const LIVE = 4;
export const SLOW_MS = 5000;
const HOUR = 3600_000;

export interface Check { status: number; ms: number | null; at: number; fails: number }

/** Picks the next streams to check and keeps the results. */
export class Results {
  byKey = new Map<string, Stream[]>();
  private streams = new Map<string, Stream>();
  private shuffle = new Map<string, number>();
  private languages = new Map<string, string[]>();
  checks: Map<string, Check>;
  constructor(checks = new Map<string, Check>()) { this.checks = checks; }

  /** Replaces the channel list. Check results survive for streams that are still listed. */
  store(c: Catalog) {
    this.streams = new Map(c.streams.map((s) => [s.url, s]));
    this.languages = new Map(c.channels.map((x) => [x.key, x.languages]));
    this.byKey = new Map();
    for (const s of c.streams) {
      const list = this.byKey.get(s.key);
      if (list) list.push(s); else this.byKey.set(s.key, [s]);
    }
    for (const url of this.checks.keys()) if (!this.streams.has(url)) this.checks.delete(url);
    for (const s of c.streams) if (!this.shuffle.has(s.url)) this.shuffle.set(s.url, Math.random());
  }

  private statusOf = (s: Stream) => (s.app ? APP_ONLY : this.checks.get(s.url)?.status ?? UNCHECKED);

  status(key: string): number {
    const list = this.byKey.get(key) ?? [];
    const best = Math.max(APP_ONLY, ...list.map(this.statusOf));
    // Dead in a browser, but it has a stream that only the apps can open.
    return best === DEAD && list.some((s) => s.app) ? APP_ONLY : best;
  }

  /** Favourites first, then the chosen languages, then the rest in a random order so all genres fill evenly. */
  due(now: number, limit: number, chosen: string[], favourites: Set<string>, busy: Set<string>): string[] {
    const want = new Set(chosen);
    const rank = (s: Stream) => {
      const c = this.checks.get(s.url);
      return (favourites.has(s.key) ? 0 : 4) + (this.languages.get(s.key)?.some((l) => want.has(l)) ? 0 : 2) + (c ? 1 : 0)
        + (this.shuffle.get(s.url) ?? 0);
    };
    const out: [number, string][] = [];
    for (const s of this.streams.values()) {
      if (s.app || busy.has(s.url)) continue;
      const c = this.checks.get(s.url);
      // Live channels are checked again daily, like on Android, to save data.
      if (c && c.at > now - (c.status >= SLOW ? 24 * HOUR : c.fails < 2 ? 2 * HOUR : 24 * HOUR)) continue;
      out.push([rank(s), s.url]);
    }
    return out.sort((a, b) => a[0] - b[0]).slice(0, limit).map((x) => x[1]);
  }

  /** Saves results (`null` = dead) and returns the channels' new status. */
  record(results: [string, number | null][], now: number): [string, number][] {
    const keys = new Set<string>();
    for (const [url, ms] of results) {
      const s = this.streams.get(url);
      if (!s) continue;
      const fails = ms === null ? (this.checks.get(url)?.fails ?? 0) + 1 : 0;
      this.checks.set(url, { status: ms === null ? DEAD : ms > SLOW_MS ? SLOW : LIVE, ms, at: now, fails });
      keys.add(s.key);
    }
    return [...keys].map((k) => [k, this.status(k)]);
  }

  /** A channel's streams that a browser may open, the one most likely to work first. */
  playable(key: string): Stream[] {
    const ms = (s: Stream) => this.checks.get(s.url)?.ms ?? 1e9;
    return (this.byKey.get(key) ?? []).filter((s) => !s.app)
      .sort((a, b) => this.statusOf(b) - this.statusOf(a) || b.quality - a.quality || ms(a) - ms(b));
  }
}

/** Small choices. Read again before each change, so two open tabs don't undo each other. */
export function setting<T>(name: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(`corsaircast.${name}`) ?? "null") ?? fallback; } catch { return fallback; }
}
export function saveSetting(name: string, value: unknown) {
  try { localStorage.setItem(`corsaircast.${name}`, JSON.stringify(value)); } catch { /* storage is off or full */ }
}

/** The channel list and results are too big for localStorage. Private windows may refuse, so failure is fine. */
const db = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open("corsaircast", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
let opened: Promise<IDBDatabase> | undefined;
async function run<T>(mode: IDBTransactionMode, make: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const store = (await (opened ??= db())).transaction("kv", mode).objectStore("kv");
    return await new Promise<T>((ok, no) => { const r = make(store); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  } catch { return undefined; }
}
export const read = <T>(key: string) => run<T>("readonly", (s) => s.get(key));
export const write = (key: string, value: unknown) => run("readwrite", (s) => s.put(value, key));
