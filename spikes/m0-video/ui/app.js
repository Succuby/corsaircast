const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);

// Fixed list for the test. All six delivered video on 2026-12-22.
const CHANNELS = [
  { name: "DW English", lang: "English", url: "https://dwamdstream102.akamaized.net/hls/live/2015525/dwstream102/master.m3u8" },
  { name: "Al Jazeera English", lang: "English", url: "https://live-hls-apps-aje-fa.getaj.net/AJE/index.m3u8" },
  { name: "CGTN Documentary", lang: "English", url: "https://english-livebkali.cgtn.com/live/doccgtn.m3u8" },
  { name: "Digi 24", lang: "Romanian", url: "https://edge-ar.rcs-rds.ro/digi24ar/index.m3u8" },
  { name: "Euronews", lang: "French", url: "https://cdn-euronews.akamaized.net/live/eds/euronews-fr/25026/index.m3u8" },
  { name: "Euronews", lang: "English", url: "https://cdn-euronews.akamaized.net/live/eds/euronews-en/25002/index.m3u8" },
];
const GIVE_UP_MS = 20000;

let current = null;
let tunedAt = 0;
let firstPicture = null;
let lastPosition = null;
let lastMoved = 0;
let muted = false;
let quietTimer;

function message(title, text) {
  $("message").hidden = !title;
  $("message-title").textContent = title || "";
  $("message-text").textContent = text || "";
}
function state(kind, text) {
  $("state").className = `state ${kind}`;
  $("state").textContent = text;
}

function drawChannels() {
  const lang = $("language").value;
  $("channels").replaceChildren(...CHANNELS.filter((c) => !lang || c.lang === lang).map((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "channel";
    b.setAttribute("aria-current", String(c === current));
    const name = document.createElement("strong");
    name.textContent = c.name;
    const l = document.createElement("span");
    l.textContent = c.lang;
    b.append(name, l);
    b.addEventListener("click", () => tune(c));
    return b;
  }));
}

async function tune(c) {
  current = c;
  tunedAt = performance.now();
  firstPicture = null;
  lastPosition = null;
  lastMoved = tunedAt;
  $("title").textContent = c.name;
  $("stats").textContent = "";
  $("stage").classList.add("no-video");
  state("slow", "Tuning in");
  message();
  drawChannels();
  try {
    await invoke("play", { url: c.url });
  } catch (e) {
    current = null;
    state("off", "Offline");
    message("The player could not start", String(e));
  }
}

async function poll() {
  try {
    const s = await invoke("status");
    if (current) {
      const now = performance.now();
      if (s.position !== null && s.position !== lastPosition) {
        // The first reading only sets the baseline; it may belong to the old channel.
        if (lastPosition !== null && s.width) {
          if (firstPicture === null) firstPicture = now - tunedAt;
          lastMoved = now;
        }
        lastPosition = s.position;
      }
      const stalled = now - lastMoved;
      if (firstPicture !== null && stalled < 1500) {
        $("stage").classList.remove("no-video");
        state("live", "Live");
        message();
      } else if (stalled > GIVE_UP_MS || (s.idle && now - tunedAt > 1500)) {
        $("stage").classList.add("no-video");
        state("off", "Offline");
        message("Signal lost", `${current.name} is not sending video right now. Pick another channel.`);
      } else {
        state("slow", firstPicture === null ? "Tuning in" : "Buffering");
      }
      if (firstPicture !== null && s.width) {
        const decode = s.hwdec && s.hwdec !== "no" ? `graphics card (${s.hwdec})` : "processor";
        $("stats").textContent = [
          `${s.width} × ${s.height}`,
          s.fps ? `${s.fps.toFixed(0)} fps` : null,
          s.codec,
          `decoded by ${decode}`,
          `${s.dropped ?? 0} dropped`,
          `picture in ${(firstPicture / 1000).toFixed(1)} s`,
        ].filter(Boolean).join("   ");
      }
    }
  } catch (e) {
    $("stage").classList.add("no-video");
    message("The player could not start", String(e));
  }
  setTimeout(poll, 250);
}

function wake() {
  $("stage").classList.remove("quiet");
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => {
    // Still tuning or offline: keep the controls up and check again later.
    if ($("stage").classList.contains("no-video")) wake();
    else $("stage").classList.add("quiet");
  }, 3500);
}

async function setMuted(next) {
  await invoke("set_mute", { muted: next });
  muted = next;
  $("mute").textContent = muted ? "Unmute" : "Mute";
  $("mute").setAttribute("aria-pressed", String(muted));
}
async function setFullscreen() {
  const on = await invoke("toggle_fullscreen");
  $("fullscreen").textContent = on ? "Exit full screen" : "Full screen";
}

const all = new Option("All languages", "");
$("language").append(all, ...[...new Set(CHANNELS.map((c) => c.lang))].sort().map((l) => new Option(l, l)));
$("language").addEventListener("change", drawChannels);
$("volume").addEventListener("input", (e) => invoke("set_volume", { volume: Number(e.target.value) }));
$("mute").addEventListener("click", () => setMuted(!muted));
$("fullscreen").addEventListener("click", setFullscreen);
$("stage").addEventListener("dblclick", (e) => { if (!e.target.closest("button, input, select")) setFullscreen(); });
for (const type of ["mousemove", "keydown", "focusin"]) document.addEventListener(type, wake);
document.addEventListener("keydown", (e) => {
  if (e.target.closest("select, input")) return;
  if (e.key === "f") setFullscreen();
  if (e.key === "m") setMuted(!muted);
});

$("stage").classList.add("no-video");
drawChannels();
wake();
poll();
