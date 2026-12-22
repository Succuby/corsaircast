#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod catalog;
mod checker;
mod db;
mod mpv;
mod net;

use db::{Db, Item};
use mpv::Mpv;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    path::PathBuf,
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, SetWindowPos, HWND_BOTTOM, SWP_NOACTIVATE, WS_CHILD, WS_VISIBLE,
};

const SS_BLACKRECT: u32 = 4;
const CATALOG_MAX_AGE: i64 = 24 * 3600;

pub struct App {
    db: Mutex<Db>,
    client: reqwest::Client,
    queue: Mutex<checker::Queue>,
    playing: AtomicBool,
    offline: AtomicBool,
    refreshing: AtomicBool,
    mpv: Result<Mpv, String>,
    /// Streams of the channel being tuned, fixed so "try the next one" is stable.
    attempts: Mutex<Vec<catalog::Stream>>,
}
struct Video(isize);
type Shared<'a> = State<'a, Arc<App>>;

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}
fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
struct Loaded {
    items: Vec<Item>,
    languages: BTreeMap<String, String>,
    countries: BTreeMap<String, String>,
    chosen: Vec<String>,
    volume: f64,
    offline: bool,
}

#[tauri::command(async)]
fn load(app: Shared) -> Result<Loaded, String> {
    let db = app.db.lock().unwrap();
    Ok(Loaded {
        items: db.items().map_err(text)?,
        languages: db.names("languages_all"),
        countries: db.names("countries_all"),
        chosen: db.chosen_languages(),
        volume: db.setting("volume").and_then(|v| v.parse().ok()).unwrap_or(70.0),
        offline: app.offline.load(Ordering::Relaxed),
    })
}

/// Downloads the channel list. The window reloads its data on "catalog".
async fn refresh_catalog(handle: &AppHandle, app: &Arc<App>) -> Result<(), String> {
    if app.refreshing.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let result = async {
        let c = catalog::download(&app.client).await?;
        app.db.lock().unwrap().store(&c, now()).map_err(text)?;
        app.queue.lock().unwrap().reorder();
        Ok(())
    }
    .await;
    app.refreshing.store(false, Ordering::SeqCst);
    let _ = handle.emit("catalog", result.as_ref().err());
    result
}

#[tauri::command]
async fn refresh(handle: AppHandle, app: Shared<'_>) -> Result<(), String> {
    refresh_catalog(&handle, &app).await
}

#[tauri::command(async)]
fn set_languages(app: Shared, languages: Vec<String>) -> Result<(), String> {
    let json = serde_json::to_string(&languages).map_err(text)?;
    app.db.lock().unwrap().set_setting("languages", &json).map_err(text)?;
    app.queue.lock().unwrap().reorder();
    Ok(())
}

#[tauri::command(async)]
fn set_favourite(app: Shared, key: String, on: bool) -> Result<(), String> {
    app.db.lock().unwrap().set_favourite(&key, on).map_err(text)
}

fn player<'a>(app: &'a Shared) -> Result<&'a Mpv, String> {
    app.mpv.as_ref().map_err(Clone::clone)
}

/// Tunes stream number `attempt` of a channel. Returns how many streams it has.
#[tauri::command(async)]
fn play(app: Shared, key: String, attempt: usize) -> Result<usize, String> {
    let m = player(&app)?;
    let mut list = app.attempts.lock().unwrap();
    if attempt == 0 || list.first().is_none_or(|s| s.key != key) {
        let db = app.db.lock().unwrap();
        *list = db.streams(&key).map_err(text)?;
        db.watched(&key, now()).map_err(text)?;
    }
    let s = list.get(attempt).ok_or("no more streams")?;
    app.playing.store(true, Ordering::Relaxed);
    m.set("user-agent", s.user_agent.as_deref().unwrap_or(net::USER_AGENT))?;
    m.set("referrer", s.referrer.as_deref().unwrap_or(""))?;
    m.command(&["loadfile", &s.url, "replace"])?;
    Ok(list.len())
}

/// Watching a channel is the best check there is, so keep its result.
#[tauri::command(async)]
fn report(handle: AppHandle, app: Shared, attempt: usize, ms: Option<u32>) {
    let url = app.attempts.lock().unwrap().get(attempt).map(|s| s.url.clone());
    if let Some(url) = url {
        if !app.offline.load(Ordering::Relaxed) {
            // Tuning in takes longer than a check, so it never counts as slow.
            checker::emit(&handle, &app, &[(url, ms.map(|m| m.min(checker::SLOW_MS)))], false);
        }
    }
}

#[tauri::command(async)]
fn stop(app: Shared) -> Result<(), String> {
    app.playing.store(false, Ordering::Relaxed);
    player(&app)?.command(&["stop"])
}

#[tauri::command(async)]
fn set_volume(app: Shared, volume: f64) -> Result<(), String> {
    let v = volume.clamp(0.0, 100.0).to_string();
    app.db.lock().unwrap().set_setting("volume", &v).map_err(text)?;
    player(&app)?.set("volume", &v)
}
#[tauri::command(async)]
fn set_mute(app: Shared, muted: bool) -> Result<(), String> {
    player(&app)?.set("mute", if muted { "yes" } else { "no" })
}

#[tauri::command]
fn set_fullscreen(window: WebviewWindow, on: bool) -> Result<(), String> {
    window.set_fullscreen(on).map_err(text)
}

#[derive(Serialize)]
struct PlayerStatus {
    idle: bool,
    position: Option<f64>,
    height: Option<u32>,
}
#[tauri::command(async)]
fn player_status(app: Shared) -> Result<PlayerStatus, String> {
    let m = player(&app)?;
    Ok(PlayerStatus {
        idle: m.get("idle-active").as_deref() == Some("yes"),
        position: m.get("time-pos").and_then(|v| v.parse().ok()),
        height: m.get("height").and_then(|v| v.parse().ok()),
    })
}

/// WebView2 can report "resource busy" for a moment, so give it a few tries.
fn open_window(app: &tauri::App) -> tauri::Result<WebviewWindow> {
    let mut tries = 0;
    loop {
        let made = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
            .title("CorsairCast")
            .inner_size(1280.0, 800.0)
            .min_inner_size(760.0, 520.0)
            .center()
            .transparent(true)
            .build();
        match made {
            Err(e) if tries < 4 => {
                eprintln!("window: {e}, trying again");
                tries += 1;
                std::thread::sleep(Duration::from_millis(600));
            }
            other => return other,
        }
    }
}

/// The video sits in its own child window under the transparent web view.
fn video_window(window: &WebviewWindow) -> Result<isize, Box<dyn std::error::Error>> {
    let size = window.inner_size()?;
    let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
    let parent = window.hwnd()?.0;
    let video = unsafe {
        // No WS_CLIPSIBLINGS: the web view covers this window completely,
        // so clipping would leave nothing of the video to draw.
        CreateWindowExW(
            0, class.as_ptr(), null(), WS_CHILD | WS_VISIBLE | SS_BLACKRECT, 0, 0,
            size.width as i32, size.height as i32, parent as _, null_mut(), null_mut(), null(),
        )
    } as isize;
    if video == 0 {
        return Err("could not create the video window".into());
    }
    place(video, size.width, size.height);
    Ok(video)
}
fn place(video: isize, w: u32, h: u32) {
    unsafe {
        SetWindowPos(video as _, HWND_BOTTOM, 0, 0, w as i32, h as i32, SWP_NOACTIVATE);
    }
}

fn setup(tauri_app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let dir = match std::env::var_os("CORSAIRCAST_DATA") {
        Some(d) => PathBuf::from(d),
        None => tauri_app.path().app_local_data_dir()?,
    };
    std::fs::create_dir_all(&dir)?;
    let db = Db::open(&dir.join("corsaircast.db"))?;
    let volume = db.setting("volume").unwrap_or_else(|| "70".into());

    let window = open_window(tauri_app)?;
    let video = video_window(&window)?;
    let mpv = Mpv::new(&[
        ("wid", &video.to_string()),
        ("vo", "gpu-next,gpu"),
        ("gpu-context", "d3d11"),
        ("hwdec", "auto-safe"),
        ("idle", "yes"),
        ("force-window", "yes"),
        ("osc", "no"),
        ("osd-level", "0"),
        ("input-default-bindings", "no"),
        ("input-vo-keyboard", "no"),
        ("load-scripts", "no"),
        ("ytdl", "no"),
        ("network-timeout", "15"),
        ("demuxer-max-bytes", "64MiB"),
        ("volume", &volume),
    ]);
    match &mpv {
        // For troubleshooting: set CORSAIRCAST_MPV_LOG to a file path.
        Ok(m) => {
            if let Ok(path) = std::env::var("CORSAIRCAST_MPV_LOG") {
                m.set("log-file", &path)?;
            }
        }
        Err(e) => eprintln!("{e}"),
    }
    let stale = db.setting("catalog_at").and_then(|v| v.parse().ok()).unwrap_or(0) + CATALOG_MAX_AGE < now();
    let app = Arc::new(App {
        db: Mutex::new(db),
        client: net::client(),
        queue: Mutex::default(),
        playing: AtomicBool::new(false),
        offline: AtomicBool::new(false),
        refreshing: AtomicBool::new(false),
        mpv,
        attempts: Mutex::default(),
    });
    tauri_app.manage(app.clone());
    tauri_app.manage(Video(video));

    let handle = tauri_app.handle().clone();
    checker::start(handle.clone(), app.clone());
    tauri::async_runtime::spawn(async move {
        let mut wait = if stale { 0 } else { CATALOG_MAX_AGE as u64 };
        loop {
            tokio::time::sleep(Duration::from_secs(wait)).await;
            wait = if refresh_catalog(&handle, &app).await.is_ok() { CATALOG_MAX_AGE as u64 } else { 60 };
        }
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .setup(setup)
        .on_window_event(|window, event| {
            if let (WindowEvent::Resized(s), Some(v)) = (event, window.try_state::<Video>()) {
                place(v.0, s.width, s.height);
            }
        })
        .invoke_handler(tauri::generate_handler![
            load, refresh, set_languages, set_favourite, play, report, stop, set_volume, set_mute, set_fullscreen, player_status
        ])
        .run(tauri::generate_context!())
        .expect("CorsairCast could not start");
}
