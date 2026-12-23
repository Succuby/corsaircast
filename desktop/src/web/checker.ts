/** Tests one stream by fetching a real piece of video, the way checker.rs does. */
import { isPublicUrl } from "./catalog.ts";

const TIMEOUT = 15_000;

/** Can this browser decode it? Unknown codecs get the benefit of the doubt. */
type Codecs = (codecs: string) => boolean;
const browserCodecs: Codecs = (c) => {
  const source = globalThis.MediaSource ?? (globalThis as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
  return !source || source.isTypeSupported(`video/mp4; codecs="${c}"`);
};

export function parsePlaylist(text: string, plays: Codecs = browserCodecs): { next?: string; segment?: string } {
  let variant: boolean | null = null;
  let last: string | undefined;
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (!line) continue;
    if (line.startsWith("#EXT-X-STREAM-INF")) {
      const codecs = line.match(/CODECS="([^"]+)"/)?.[1];
      variant = !codecs || plays(codecs);
    } else if (/^#EXT-X-(SESSION-)?KEY/.test(line)) {
      // Paid-TV copy protection: we cannot play it.
      if (/skd:\/\/|widevine|playready|edef8ba9|com\.apple\.streamingkeydelivery/i.test(line)) return {};
    } else if (!line.startsWith("#")) {
      if (variant) return { next: line };
      if (variant === null) last = line;
    }
  }
  return { segment: last };
}

const start = (b: Uint8Array) => new TextDecoder().decode(b.subarray(0, 400)).replace(/^\uFEFF/, "").trimStart();
export const isPlaylist = (b: Uint8Array) => start(b).startsWith("#EXTM3U");
export const isDash = (b: Uint8Array) => start(b).includes("<MPD");
const isPage = (b: Uint8Array, type: string) => !b.length || start(b).startsWith("<") || /text\/html|application\/json/.test(type);

export interface Piece { url: string; type: string; body: Uint8Array }

/** Reads a playlist to its end, but only the first bytes of anything else. */
export async function fetchPiece(url: string, signal: AbortSignal): Promise<Piece | null> {
  if (!isPublicUrl(url)) return null;
  const stop = new AbortController();
  const end = () => stop.abort();
  signal.addEventListener("abort", end);
  try {
    const r = await fetch(url, { signal: stop.signal, credentials: "omit", cache: "no-store" });
    if (!r.ok || !r.body) return null;
    const reader = r.body.getReader();
    let body = new Uint8Array();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const more = new Uint8Array(body.length + value.length);
      more.set(body);
      more.set(value, body.length);
      body = more;
      if (body.length >= 1 << 20 || (body.length >= 400 && !isPlaylist(body))) break;
    }
    return { url: r.url || url, type: (r.headers.get("content-type") ?? "").toLowerCase(), body };
  } finally {
    signal.removeEventListener("abort", end);
    end();
  }
}

async function follow(first: string, signal: AbortSignal): Promise<boolean> {
  let url = first;
  // address -> list of qualities -> list of segments
  for (let n = 0; n < 3; n++) {
    const p = await fetchPiece(url, signal);
    if (!p) return false;
    if (!isPlaylist(p.body)) return isDash(p.body) || (/video\/(mp4|webm)/.test(p.type) && !isPage(p.body, p.type));
    const { next, segment } = parsePlaylist(new TextDecoder().decode(p.body));
    if (next) { url = new URL(next, p.url).href; continue; }
    if (!segment) return false;
    const s = await fetchPiece(new URL(segment, p.url).href, signal);
    return Boolean(s && !isPage(s.body, s.type));
  }
  return false;
}

/** Milliseconds until video arrived, or `null` when the stream does not work in this browser. */
export async function probe(url: string): Promise<number | null> {
  const began = performance.now();
  try {
    return (await follow(url, AbortSignal.timeout(TIMEOUT))) ? Math.round(performance.now() - began) : null;
  } catch { return null; }
}
