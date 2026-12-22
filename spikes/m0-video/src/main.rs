#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! M0 test: a child window at the bottom of the stack holds the mpv video and
//! the transparent web view with the controls sits on top of it.
mod mpv;

use mpv::Mpv;
use serde::Serialize;
use std::{ptr::null, ptr::null_mut, sync::Mutex};
use tauri::{Manager, State, WebviewWindow, WindowEvent};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, SetWindowPos, HWND_BOTTOM, SWP_NOACTIVATE, WS_CHILD, WS_VISIBLE,
};

const SS_BLACKRECT: u32 = 4;

struct Player {
    mpv: Mutex<Result<Mpv, String>>,
    /// Native handle of the video window, kept as a number so it can be shared.
    video: isize,
}

#[derive(Serialize, Default)]
struct Status {
    idle: bool,
    buffering: bool,
    position: Option<f64>,
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<f64>,
    codec: Option<String>,
    hwdec: Option<String>,
    dropped: Option<u32>,
    volume: Option<f64>,
    muted: bool,
}

fn with<T>(p: &State<Player>, f: impl FnOnce(&Mpv) -> Result<T, String>) -> Result<T, String> {
    match &*p.mpv.lock().map_err(|e| e.to_string())? {
        Ok(m) => f(m),
        Err(e) => Err(e.clone()),
    }
}

#[tauri::command]
fn play(p: State<Player>, url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("only http and https streams are allowed".into());
    }
    with(&p, |m| m.command(&["loadfile", &url, "replace"]))
}

#[tauri::command]
fn set_volume(p: State<Player>, volume: f64) -> Result<(), String> {
    with(&p, |m| m.set("volume", &volume.clamp(0.0, 100.0).to_string()))
}

#[tauri::command]
fn set_mute(p: State<Player>, muted: bool) -> Result<(), String> {
    with(&p, |m| m.set("mute", if muted { "yes" } else { "no" }))
}

#[tauri::command]
fn toggle_fullscreen(window: WebviewWindow) -> Result<bool, String> {
    let next = !window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn status(p: State<Player>) -> Result<Status, String> {
    with(&p, |m| {
        let yes = |n: &str| m.get(n).as_deref() == Some("yes");
        Ok(Status {
            idle: yes("idle-active"),
            buffering: yes("paused-for-cache"),
            position: m.get("time-pos").and_then(|v| v.parse().ok()),
            width: m.get("width").and_then(|v| v.parse().ok()),
            height: m.get("height").and_then(|v| v.parse().ok()),
            fps: m.get("estimated-vf-fps").and_then(|v| v.parse().ok()),
            codec: m.get("video-format"),
            hwdec: m.get("hwdec-current"),
            dropped: m.get("frame-drop-count").and_then(|v| v.parse().ok()),
            volume: m.get("volume").and_then(|v| v.parse().ok()),
            muted: yes("mute"),
        })
    })
}

/// Fit the video window to the app window and keep it under the web view.
fn place(video: isize, w: u32, h: u32) {
    unsafe {
        SetWindowPos(video as _, HWND_BOTTOM, 0, 0, w as i32, h as i32, SWP_NOACTIVATE);
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let window = app.get_webview_window("main").expect("main window");
            let size = window.inner_size()?;
            let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
            let video = unsafe {
                CreateWindowExW(
                    0,
                    class.as_ptr(),
                    null(),
                    // No WS_CLIPSIBLINGS: the web view covers this window completely,
                    // so clipping would leave nothing of the video to draw.
                    WS_CHILD | WS_VISIBLE | SS_BLACKRECT,
                    0,
                    0,
                    size.width as i32,
                    size.height as i32,
                    window.hwnd()?.0 as _,
                    null_mut(),
                    null_mut(),
                    null(),
                )
            } as isize;
            if video == 0 {
                return Err("could not create the video window".into());
            }
            place(video, size.width, size.height);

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
                ("volume", "60"),
            ]);
            if let Err(e) = &mpv {
                eprintln!("{e}");
            }
            app.manage(Player { mpv: Mutex::new(mpv), video });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Resized(s) = event {
                if let Some(p) = window.try_state::<Player>() {
                    place(p.video, s.width, s.height);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![play, set_volume, set_mute, toggle_fullscreen, status])
        .run(tauri::generate_context!())
        .expect("CorsairCast could not start");
}
