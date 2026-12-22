import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";

/** The Android app shows this same page in a WebView and answers the same commands. */
export const ANDROID = location.hostname === "appassets.androidplatform.net";

const handlers = new Map<string, Set<(payload: never) => void>>();
if (ANDROID) {
  document.documentElement.classList.add("android");
  Object.assign(window, {
    corsaircast: (event: string, payload: never) => handlers.get(event)?.forEach((h) => h(payload)),
  });
}

export async function invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!ANDROID) return tauriInvoke<T>(command, args);
  const r = await fetch(`/api/${command}?a=${encodeURIComponent(JSON.stringify(args))}`);
  if (!r.ok) throw await r.text();
  return r.json();
}

/** Returns a function that stops listening. */
export function listen<T>(event: string, handler: (payload: T) => void): () => void {
  if (!ANDROID) {
    const off = tauriListen<T>(event, (e) => handler(e.payload));
    return () => { off.then((f) => f()); };
  }
  const set = handlers.get(event) ?? new Set();
  handlers.set(event, set.add(handler as never));
  return () => { set.delete(handler as never); };
}

if (ANDROID) {
  listen<number[]>("insets", (v) => ["top", "right", "bottom", "left"].forEach((side, n) =>
    document.documentElement.style.setProperty(`--${side}`, `${v[n]}px`)));
  invoke("ready");
}
