/** The video, in a plain <video> element under the page. */
import type Hls from "hls.js";
import type { MediaPlayerClass } from "dashjs";
import { emit } from "../bridge";
import { fetchPiece, isDash, isPlaylist } from "./checker.ts";

type AppleVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };
const video: AppleVideo = document.createElement("video");
video.playsInline = true;
video.setAttribute("aria-hidden", "true");
document.body.prepend(video);

let hls: Hls | undefined;
let dash: MediaPlayerClass | undefined;
/** Bumped on every play and stop, so late answers for the last channel are dropped. */
let turn = 0;
let idle = true;
let seconds = 0;
let last = 0;

async function kind(url: string): Promise<"hls" | "dash" | "file"> {
  const path = new URL(url).pathname.toLowerCase();
  if (path.endsWith(".m3u8")) return "hls";
  if (path.endsWith(".mpd")) return "dash";
  const p = await fetchPiece(url, AbortSignal.timeout(8000)).catch(() => null);
  return p && isPlaylist(p.body) ? "hls" : p && isDash(p.body) ? "dash" : "file";
}

function clear() {
  hls?.destroy();
  dash?.destroy();
  hls = dash = undefined;
  video.removeAttribute("src");
  video.load();
  seconds = last = 0;
}

export async function play(url: string) {
  const mine = ++turn;
  clear();
  idle = false;
  const failed = () => { if (mine === turn) idle = true; };
  try {
    const type = await kind(url);
    if (type === "hls") {
      const { default: Hls } = await import("hls.js");
      if (mine !== turn) return;
      if (Hls.isSupported()) {
        const h = hls = new Hls({ capLevelToPlayerSize: true, backBufferLength: 30 });
        let recovered = false;
        h.on(Hls.Events.ERROR, (_, e) => {
          if (!e.fatal) return;
          if (e.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) { recovered = true; h.recoverMediaError(); } else failed();
        });
        h.loadSource(url);
        h.attachMedia(video);
      } else video.src = url;
    } else if (type === "dash") {
      const { MediaPlayer } = await import("dashjs");
      if (mine !== turn) return;
      const d = dash = MediaPlayer().create();
      d.updateSettings({ debug: { logLevel: 0 } });
      d.on(MediaPlayer.events.ERROR, failed);
      d.initialize(video, url, false);
    } else {
      if (mine !== turn) return;
      video.src = url;
    }
    await start(mine);
  } catch { failed(); }
}

async function start(mine: number) {
  try { await video.play(); } catch (e) {
    if (mine !== turn || (e as Error).name !== "NotAllowedError") return;
    // The browser refuses sound until the visitor clicks something, so begin without it.
    mute(true);
    emit("muted", true);
    await video.play().catch(() => {});
  }
}

export function stop() {
  turn++;
  idle = true;
  clear();
}

video.addEventListener("ended", () => { idle = true; });
video.addEventListener("error", () => { if (!hls && !dash && video.getAttribute("src")) idle = true; });

/** Counts seconds that really played. A live stream's own clock also jumps while it catches up. */
export function status() {
  const step = video.currentTime - last;
  last = video.currentTime;
  if (step > 0 && step < 3) seconds += step;
  // Paused with a media key or the phone's own controls: that is not a stall.
  else if (video.paused && seconds > 0) seconds += 0.001;
  return { idle, position: seconds > 0 ? seconds : null, height: video.videoHeight || null };
}

export const mute = (on: boolean) => { video.muted = on; };
export const volume = (v: number) => { video.volume = Math.min(100, Math.max(0, v)) / 100; };

export async function fullscreen(on: boolean) {
  if (!on) { if (document.fullscreenElement) await document.exitFullscreen(); return; }
  if (document.documentElement.requestFullscreen) {
    try { await document.documentElement.requestFullscreen(); } catch { emit("fullscreen", false); return; }
    const o = screen.orientation as ScreenOrientation & { lock?: (to: string) => Promise<void> };
    if (matchMedia("(hover: none)").matches) o?.lock?.("landscape").catch(() => {});
  } else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen(); // iPhone
}
document.addEventListener("fullscreenchange", () => emit("fullscreen", Boolean(document.fullscreenElement)));
video.addEventListener("webkitendfullscreen", () => { emit("fullscreen", false); if (!idle) video.play().catch(() => {}); });
