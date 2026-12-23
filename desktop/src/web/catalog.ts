/** Downloads the iptv-org lists and joins them. Same rules as catalog.rs, plus what a browser can reach. */
const API = "https://iptv-org.github.io/api/";

export interface Channel { key: string; name: string; country: string | null; languages: string[]; genres: string[]; logo: string | null }
export interface Stream {
  url: string;
  key: string;
  quality: number;
  /** A browser is not allowed to open it: plain http, or it needs a Referer header. */
  app: boolean;
}
export interface Catalog {
  at: number;
  channels: Channel[];
  streams: Stream[];
  languages: Record<string, string>;
  countries: Record<string, string>;
}

interface ApiChannel { id: string; name: string; country: string | null; categories: string[]; is_nsfw: boolean }
interface ApiStream { channel: string | null; feed: string | null; url: string; quality: string | null; referrer: string | null }
interface ApiFeed { channel: string; id: string; name: string; is_main: boolean; languages: string[] }
interface ApiLogo { channel: string; feed: string | null; in_use: boolean; width: number; url: string }
interface ApiName { code: string; name: string }
export interface Lists { channels: ApiChannel[]; streams: ApiStream[]; feeds: ApiFeed[]; logos: ApiLogo[]; blocklist: { channel: string }[] }

/** Channel lists are written by strangers, so never let one point at a device on the visitor's own network. */
export function isPublicUrl(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const u = new URL(text);
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const h = u.hostname.replace(/\.$/, "").toLowerCase();
  // An IPv6 address: only the global range, which starts with 2 or 3.
  if (h.startsWith("[")) return /^\[[23][0-9a-f]{3}:/.test(h);
  const ip = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128));
  }
  return h.includes(".") && !/\.(local|localhost|lan|internal|home\.arpa)$/.test(h);
}

const SCIFI = ["sci-fi", "scifi", "sci fi", "syfy", "science fiction", "ciencia ficci", "star trek", "stargate",
  "doctor who", "twilight zone", "outer limits", "battlestar", "farscape", "andromeda", "babylon 5"];
const DRAMA = ["drama", "novela", "telenovel"];
const GENRE: Record<string, string> = {
  series: "drama", animation: "kids", science: "learning", education: "learning", legislative: "public",
  cooking: "lifestyle", travel: "lifestyle", outdoor: "lifestyle", auto: "lifestyle", relax: "lifestyle",
};
for (const g of ["kids", "lifestyle", "public", "news", "movies", "sports", "documentary", "music", "entertainment", "comedy",
  "family", "culture", "classic", "business", "religious", "weather", "shop", "general"]) GENRE[g] = g;

export function genres(name: string, categories: string[]): string[] {
  const lower = name.toLowerCase();
  const out = new Set<string>();
  // iptv-org has no science fiction or drama category, so names decide.
  if (SCIFI.some((w) => lower.includes(w))) out.add("scifi");
  if (DRAMA.some((w) => lower.includes(w))) out.add("drama");
  for (const c of categories) if (Object.hasOwn(GENRE, c)) out.add(GENRE[c]);
  return out.size ? [...out] : ["other"];
}

const isQualityName = (name: string) => ["SD", "HD", "FHD", "UHD", "4K"].includes(name.toUpperCase());

export function join({ channels, streams, feeds, logos, blocklist }: Lists): Pick<Catalog, "channels" | "streams"> {
  const blocked = new Set(blocklist.map((b) => b.channel));
  const known = new Map(channels
    .filter((c) => !c.is_nsfw && !blocked.has(c.id) && !c.categories.includes("xxx")).map((c) => [c.id, c]));
  const main = new Map<string, ApiFeed>();
  const byId = new Map<string, ApiFeed>();
  for (const f of feeds) {
    byId.set(`${f.channel}@${f.id}`, f);
    if (f.is_main) main.set(f.channel, f);
  }
  // Best logo per channel and per feed: one in use first, then the widest.
  const logo = new Map<string, ApiLogo>();
  for (const l of logos) {
    if (!l.url.startsWith("http")) continue;
    const id = `${l.channel}@${l.feed ?? ""}`;
    const old = logo.get(id);
    if (!old || (l.in_use !== old.in_use ? l.in_use : l.width > old.width)) logo.set(id, l);
  }

  const out = new Map<string, Channel>();
  const list: Stream[] = [];
  const seen = new Set<string>();
  for (const s of streams) {
    // Streams not tied to a channel have no language, genre or safety flag.
    const c = s.channel ? known.get(s.channel) : undefined;
    if (!c || !isPublicUrl(s.url)) continue;
    // Pages on https may not open plain http. Many of those servers answer on https too, so try that.
    const u = new URL(s.url);
    const app = Boolean(s.referrer) || (u.protocol === "http:" && u.port !== "");
    if (!app) u.protocol = "https:";
    if (seen.has(u.href)) continue;
    seen.add(u.href);

    const mainFeed = main.get(c.id);
    const feed = (s.feed ? byId.get(`${c.id}@${s.feed}`) : undefined) ?? mainFeed;
    const same = !feed || !mainFeed || feed.is_main
      || (isQualityName(feed.name) && feed.languages.join() === mainFeed.languages.join());
    const key = same ? c.id : `${c.id}@${feed.id}`;
    if (!out.has(key)) {
      out.set(key, {
        key,
        name: same ? c.name : `${c.name} (${feed.name})`,
        country: c.country,
        languages: feed?.languages ?? [],
        genres: genres(c.name, c.categories),
        logo: (logo.get(`${c.id}@${feed?.id ?? ""}`) ?? logo.get(`${c.id}@`))?.url ?? null,
      });
    }
    list.push({ url: u.href, key, quality: parseInt(s.quality ?? "") || 0, app });
  }
  return { channels: [...out.values()], streams: list };
}

async function get<T>(name: string): Promise<T> {
  const r = await fetch(`${API}${name}.json`, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`${name}: the server answered ${r.status}`);
  return r.json();
}

export async function download(): Promise<Catalog> {
  const [channels, streams, feeds, logos, blocklist, languages, countries] = await Promise.all([
    get<ApiChannel[]>("channels"), get<ApiStream[]>("streams"), get<ApiFeed[]>("feeds"), get<ApiLogo[]>("logos"),
    get<{ channel: string }[]>("blocklist"), get<ApiName[]>("languages"), get<ApiName[]>("countries"),
  ]);
  const c = join({ channels, streams, feeds, logos, blocklist });
  if (!c.channels.length) throw new Error("the channel list came back empty");
  const used = (codes: Iterable<string | null>, names: ApiName[]) => {
    const want = new Set(codes);
    return Object.fromEntries(names.filter((n) => want.has(n.code)).map((n) => [n.code, n.name]));
  };
  return {
    ...c,
    at: Date.now(),
    languages: used(c.channels.flatMap((x) => x.languages), languages),
    countries: used(c.channels.map((x) => x.country), countries),
  };
}
