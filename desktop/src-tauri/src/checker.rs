//! The Lookout: tests streams in the background by fetching a real piece of video.
use crate::{db::Target, net::is_public_url, now, App};
use reqwest::{Client, Response, Url};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{atomic::Ordering, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::{sync::mpsc, sync::Semaphore, time::sleep};

const WORKERS: usize = 30;
/// While a channel plays, most workers rest so the picture gets the bandwidth.
const WORKERS_WHILE_PLAYING: usize = 5;
const PER_SITE: usize = 4;
const TIMEOUT: Duration = Duration::from_secs(15);
pub const SLOW_MS: u32 = 5000;

#[derive(Default)]
pub struct Queue {
    waiting: VecDeque<Target>,
    busy: HashSet<String>,
}
impl Queue {
    /// Drop what is queued so the next pick uses the new language choice.
    pub fn reorder(&mut self) {
        self.waiting.clear();
    }
}

#[derive(Debug, PartialEq)]
enum Playlist {
    Master(String),
    Media(String),
    Unplayable,
}

fn parse_playlist(text: &str) -> Playlist {
    let mut master = false;
    let mut last = None;
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if line.starts_with("#EXT-X-STREAM-INF") {
            master = true;
        } else if line.starts_with("#EXT-X-KEY") || line.starts_with("#EXT-X-SESSION-KEY") {
            // Paid-TV copy protection: mpv cannot play it.
            let l = line.to_ascii_lowercase();
            if l.contains("skd://") || l.contains("widevine") || l.contains("playready") || l.contains("edef8ba9") || l.contains("com.apple.streamingkeydelivery") {
                return Playlist::Unplayable;
            }
        } else if !line.starts_with('#') {
            if master {
                return Playlist::Master(line.to_string());
            }
            last = Some(line.to_string());
        }
    }
    last.map_or(Playlist::Unplayable, Playlist::Media)
}

fn is_playlist(b: &[u8]) -> bool {
    let b = b.strip_prefix(b"\xef\xbb\xbf").unwrap_or(b);
    b.trim_ascii_start().starts_with(b"#EXTM3U")
}

fn is_media(b: &[u8], content_type: &str) -> bool {
    let html = b.trim_ascii_start().first() == Some(&b'<') && !b.trim_ascii_start().starts_with(b"<?xml") && !b.trim_ascii_start().starts_with(b"<MPD");
    !b.is_empty() && !html && !content_type.starts_with("text/html") && !content_type.starts_with("application/json")
}

async fn read(mut r: Response, max: usize) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    while let Some(chunk) = r.chunk().await.ok()? {
        out.extend_from_slice(&chunk);
        // A direct stream never ends, so stop once it is clearly not a playlist.
        if out.len() >= max || (out.len() >= 188 && !is_playlist(&out)) {
            break;
        }
    }
    Some(out)
}

async fn get(client: &Client, url: Url, t: &Target) -> Option<Response> {
    if !is_public_url(&url) {
        return None;
    }
    let mut q = client.get(url);
    if let Some(ua) = &t.user_agent {
        q = q.header("User-Agent", ua);
    }
    if let Some(r) = &t.referrer {
        q = q.header("Referer", r);
    }
    q.send().await.ok().filter(|r| r.status().is_success())
}

fn content_type(r: &Response) -> String {
    r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase()
}

async fn follow(client: &Client, t: &Target) -> Option<()> {
    let mut url = Url::parse(&t.url).ok()?;
    // address -> list of qualities -> list of segments
    for _ in 0..3 {
        let r = get(client, url, t).await?;
        let (base, kind) = (r.url().clone(), content_type(&r));
        let body = read(r, 1 << 20).await?;
        if !is_playlist(&body) {
            let direct = body.first() == Some(&0x47) || kind.starts_with("video/") || kind.contains("octet-stream") || kind.contains("dash+xml");
            return (direct && is_media(&body, &kind)).then_some(());
        }
        match parse_playlist(&String::from_utf8_lossy(&body)) {
            Playlist::Unplayable => return None,
            Playlist::Master(next) => url = base.join(&next).ok()?,
            Playlist::Media(segment) => {
                let r = get(client, base.join(&segment).ok()?, t).await?;
                let kind = content_type(&r);
                let body = read(r, 188).await?;
                return is_media(&body, &kind).then_some(());
            }
        }
    }
    None
}

/// Milliseconds until video arrived, or `None` when the stream is dead.
pub async fn probe(client: &Client, t: &Target) -> Option<u32> {
    let start = Instant::now();
    tokio::time::timeout(TIMEOUT, follow(client, t)).await.ok()??;
    Some(start.elapsed().as_millis() as u32)
}

#[derive(Serialize, Clone)]
struct Update {
    changed: Vec<(String, i64)>,
    offline: bool,
}

pub fn start(handle: AppHandle, app: Arc<App>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let sites: Arc<Mutex<HashMap<String, Arc<Semaphore>>>> = Arc::default();
    for n in 0..WORKERS {
        tauri::async_runtime::spawn(worker(n, app.clone(), sites.clone(), tx.clone()));
    }
    tauri::async_runtime::spawn(writer(handle, app, rx));
}

fn next(app: &App) -> Option<Target> {
    let mut q = app.queue.lock().unwrap();
    if q.waiting.is_empty() {
        let due = app.db.lock().unwrap().due(now(), 300 + q.busy.len()).unwrap_or_default();
        let fresh: Vec<_> = due.into_iter().filter(|t| !q.busy.contains(&t.url)).collect();
        q.waiting.extend(fresh);
    }
    let t = q.waiting.pop_front()?;
    q.busy.insert(t.url.clone());
    Some(t)
}

async fn worker(
    n: usize,
    app: Arc<App>,
    sites: Arc<Mutex<HashMap<String, Arc<Semaphore>>>>,
    tx: mpsc::UnboundedSender<(String, Option<u32>)>,
) {
    sleep(Duration::from_millis(500 + 40 * n as u64)).await;
    loop {
        let resting = n >= WORKERS_WHILE_PLAYING && app.playing.load(Ordering::Relaxed);
        if resting || app.offline.load(Ordering::Relaxed) {
            sleep(Duration::from_secs(1)).await;
            continue;
        }
        let Some(t) = next(&app) else {
            sleep(Duration::from_secs(20)).await;
            continue;
        };
        let site = Url::parse(&t.url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default();
        let gate = sites.lock().unwrap().entry(site).or_insert_with(|| Arc::new(Semaphore::new(PER_SITE))).clone();
        let Ok(_permit) = gate.acquire().await else { return };
        let result = probe(&app.client, &t).await;
        let _ = tx.send((t.url, result));
    }
}

async fn online(client: &Client) -> bool {
    let check = client.head("https://iptv-org.github.io/api/categories.json").timeout(Duration::from_secs(8));
    check.send().await.is_ok()
}

async fn writer(handle: AppHandle, app: Arc<App>, mut rx: mpsc::UnboundedReceiver<(String, Option<u32>)>) {
    loop {
        let Some(first) = rx.recv().await else { return };
        sleep(Duration::from_secs(1)).await;
        let mut batch = vec![first];
        while let Ok(r) = rx.try_recv() {
            batch.push(r);
        }
        // If nothing works at all, suspect our own connection before blaming channels.
        let mut offline = false;
        if batch.len() >= 3 && batch.iter().all(|(_, ms)| ms.is_none()) && !online(&app.client).await {
            offline = true;
        }
        let urls: Vec<String> = batch.iter().map(|(u, _)| u.clone()).collect();
        if offline {
            app.offline.store(true, Ordering::Relaxed);
            batch.clear();
        }
        emit(&handle, &app, &batch, offline);
        {
            let mut q = app.queue.lock().unwrap();
            for u in &urls {
                q.busy.remove(u);
            }
        }
        if offline {
            while !online(&app.client).await {
                sleep(Duration::from_secs(10)).await;
            }
            // Results from checks that were running during the outage don't count.
            while let Ok((u, _)) = rx.try_recv() {
                app.queue.lock().unwrap().busy.remove(&u);
            }
            app.offline.store(false, Ordering::Relaxed);
            emit(&handle, &app, &[], false);
        }
    }
}

pub fn emit(handle: &AppHandle, app: &App, results: &[(String, Option<u32>)], offline: bool) {
    let mut db = app.db.lock().unwrap();
    let changed = db.record(results, SLOW_MS, now()).unwrap_or_default();
    drop(db);
    let _ = handle.emit("status", Update { changed, offline });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playlists() {
        assert_eq!(parse_playlist("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/a.m3u8\n"), Playlist::Master("low/a.m3u8".into()));
        assert_eq!(parse_playlist("#EXTM3U\r\n#EXTINF:6,\r\n1.ts\r\n#EXTINF:6,\r\n2.ts\r\n"), Playlist::Media("2.ts".into()));
        assert_eq!(parse_playlist("#EXTM3U\n#EXT-X-ENDLIST"), Playlist::Unplayable);
        assert_eq!(parse_playlist("#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://x\"\n1.ts"), Playlist::Unplayable);
        assert_eq!(parse_playlist("#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"k\"\n1.ts"), Playlist::Media("1.ts".into()));
    }

    #[test]
    fn web_pages_are_not_video() {
        assert!(is_playlist(b"\xef\xbb\xbf#EXTM3U\n"));
        assert!(!is_media(b"<!DOCTYPE html>", ""));
        assert!(!is_media(b"", "video/mp2t"));
        assert!(!is_media(b"{}", "application/json"));
        assert!(is_media(&[0x47, 0x40, 0x11], "video/mp2t"));
    }
}
