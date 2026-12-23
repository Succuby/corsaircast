import { useCallback, useEffect, useRef, useState } from "react";
import { ANDROID, invoke, listen, WEB } from "./bridge";
import { APP_ONLY, type Item, type PlayerStatus } from "./data";
import { Apps, Picture } from "./Site";

/** How long a stream may stay silent before the next one is tried. */
const TUNE_MS = 15000;
const STALL_MS = 12000;

type Phase = "tuning" | "live" | "buffering" | "lost";
interface Props {
  item: Item;
  similar: Item[];
  volume: number;
  onVolume: (v: number) => void;
  onPlay: (i: Item) => void;
  onFavourite: (i: Item) => void;
  onClose: () => void;
}

export default function Player({ item, similar, volume, onVolume, onPlay, onFavourite, onClose }: Props) {
  const [phase, setPhase] = useState<Phase>("tuning");
  const [spare, setSpare] = useState(0);
  const [error, setError] = useState("");
  const [height, setHeight] = useState<number | null>(null);
  const [muted, setMuted] = useState(false);
  const [full, setFull] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [retry, setRetry] = useState(0);
  const back = useRef<HTMLButtonElement>(null);
  const timer = useRef(0);

  useEffect(() => {
    let over = false;
    let next = 0;
    let attempt = -1;
    let total = 1;
    let started = 0;
    let moved = 0;
    let last: number | null = null;
    let seen = false;
    let dropped = 0;
    let round = 1;
    // One network hiccup must not hide a channel, so short lists get a second round.
    const rounds = () => (total <= 2 ? 2 : 1);
    const failed = new Set<number>();
    // Saved only once we know the outcome, so the next visit starts with a stream that works.
    const saveFailed = async () => {
      for (const n of failed) await invoke("report", { attempt: n, ms: null });
      failed.clear();
    };

    async function tune() {
      attempt += 1;
      if (attempt >= total && round < rounds()) { round += 1; attempt = 0; }
      last = null;
      seen = false;
      setSpare(attempt);
      setPhase("tuning");
      setHeight(null);
      if (attempt >= total) { setPhase("lost"); await saveFailed(); await invoke("stop").catch(() => {}); return false; }
      total = await invoke<number>("play", { key: item.key, attempt });
      started = moved = performance.now();
      return true;
    }
    // Android stops the video while the app is hidden, so start the stall clock again.
    const back = () => { if (!document.hidden) { started = moved = performance.now(); last = null; } };
    document.addEventListener("visibilitychange", back);

    async function poll() {
      if (over) return;
      try {
        const s = await invoke<PlayerStatus>("player_status");
        if (over) return;
        const now = performance.now();
        if (s.position !== null && s.position !== last) {
          // The first reading is only a baseline: it may be left over from the last channel.
          if (last !== null && s.height) {
            moved = now;
            setHeight(s.height);
            if (!seen) {
              seen = true;
              invoke("report", { attempt, ms: Math.round(now - started) });
              failed.delete(attempt);
              saveFailed();
            }
          }
          last = s.position;
        }
        const still = now - moved;
        // An hour of good picture earns a stream its fresh tries back.
        if (seen && now - started > 36e5) { started = now; dropped = 0; }
        const ended = s.idle && now - started > 1500;
        if (ended || still > (seen ? STALL_MS : TUNE_MS)) {
          // A stream that did play and then dropped gets one fresh try.
          if (seen && dropped < 2) { dropped += 1; attempt -= 1; }
          else failed.add(attempt);
          if (over || !(await tune())) return;
        } else if (seen) setPhase(still < 1500 ? "live" : "buffering");
        next = window.setTimeout(poll, 300);
      } catch (e) { if (!over) { setError(String(e)); setPhase("lost"); } }
    }
    setError("");
    tune().then((ok) => { if (ok) poll(); }, (e) => { if (!over) { setError(String(e)); setPhase("lost"); } });
    return () => { over = true; clearTimeout(next); document.removeEventListener("visibilitychange", back); };
  }, [item.key, retry]);

  const fullscreen = useCallback((on: boolean) => { setFull(on); invoke("set_fullscreen", { on }); }, []);
  const mute = useCallback((on: boolean) => { setMuted(on); invoke("set_mute", { muted: on }); }, []);

  useEffect(() => {
    back.current?.focus();
    return () => { invoke("stop").catch(() => {}); invoke("set_mute", { muted: false }).catch(() => {}); invoke("set_fullscreen", { on: false }); };
  }, []);

  const picture = phase === "live" || phase === "buffering";
  const wake = useCallback(() => {
    setQuiet(false);
    clearTimeout(timer.current);
    if (picture) timer.current = window.setTimeout(() => setQuiet(true), 3500);
  }, [picture]);
  useEffect(() => { wake(); return () => clearTimeout(timer.current); }, [wake]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      wake();
      const slider = (e.target as HTMLElement).matches("input, select");
      if (e.key === "Escape") { if (full) fullscreen(false); else onClose(); }
      else if (e.key === "f" || e.key === "F") fullscreen(!full);
      else if (e.key === "m" || e.key === "M") mute(!muted);
      else if (!slider && e.key === "ArrowUp") { e.preventDefault(); onVolume(Math.min(100, volume + 5)); }
      else if (!slider && e.key === "ArrowDown") { e.preventDefault(); onVolume(Math.max(0, volume - 5)); }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [full, muted, volume, wake, fullscreen, mute, onVolume, onClose]);

  useEffect(() => listen("back", () => { if (full) fullscreen(false); else onClose(); }), [full, fullscreen, onClose]);

  // The browser can leave full screen, or refuse sound, on its own.
  useEffect(() => listen("fullscreen", setFull), []);
  useEffect(() => listen("muted", setMuted), []);

  const status = { tuning: ["slow", spare ? `Trying another stream (${spare + 1})` : "Tuning in"], live: ["live", "Live"], buffering: ["slow", "Buffering"], lost: ["off", "Offline"] }[phase];
  return (
    <div className={`player ${picture ? "" : "blank"} ${quiet && picture ? "quiet" : ""}`} onFocus={wake}
      onPointerMove={(e) => { if (e.pointerType === "mouse") wake(); }}
      onClick={(e) => {
        const touch = (e.nativeEvent as PointerEvent).pointerType === "touch";
        const control = (e.target as HTMLElement).closest("button, input, select, label, section");
        if (touch && picture && !quiet && !control) setQuiet(true); else wake();
      }}
      onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest("button, input, select, label")) fullscreen(!full); }}>
      <header><button ref={back} type="button" onClick={onClose}>Back to channels</button></header>
      {phase === "lost" && (
        <section className="lost" role="alert">
          <h2>{WEB && item.status === APP_ONLY ? "This channel needs the app" : error ? "The player could not start" : "Signal lost"}</h2>
          <p>{error || `${item.name} is not sending video right now.`}</p>
          {WEB && item.status === APP_ONLY ? <Apps /> : <button type="button" className="main" onClick={() => setRetry(retry + 1)}>Try again</button>}
          {(!error || item.status === APP_ONLY) && similar.length > 0 && <>
            <p>Similar channels that are live:</p>
            <div className="similar">{similar.map((s) => <button key={s.key} type="button" onClick={() => onPlay(s)}>{s.name}</button>)}</div>
          </>}
        </section>
      )}
      <footer>
        <p role="status"><span className={`status ${status[0]}`}>{status[1]}</span></p>
        <h1>{item.name}</h1>
        <div className="controls">
          <button type="button" aria-pressed={muted} onClick={() => mute(!muted)}>{muted ? "Unmute" : "Mute"}</button>
          {/* Phones have volume keys. */}
          {!ANDROID && <label className="volume">Volume
            <input type="range" min="0" max="100" value={volume} onChange={(e) => onVolume(Number(e.target.value))} />
          </label>}
          <button type="button" aria-pressed={item.favourite} onClick={() => onFavourite(item)}>
            {item.favourite ? "Remove from favourites" : "Add to favourites"}
          </button>
          {WEB && <Picture />}
          {height && picture && <span className="count">{height}p</span>}
          <button type="button" className="end" onClick={() => fullscreen(!full)}>{full ? "Exit full screen" : "Full screen"}</button>
        </div>
      </footer>
    </div>
  );
}
