# 🏴‍☠️ CorsairCast — Product Requirements Document (PRD)

**Document Version:** 1.1  
**Status:** Draft  
**Codename:** *Project Jolly Roger*  
**Platforms:** Windows Desktop (Host / Player), Android APK (Host / Remote Control / Player), Local Web Client (Any browser on LAN)

---

## 1. Executive Summary
**CorsairCast** is a self-hosted, open-source live TV aggregation and local-network broadcasting application. It pulls publicly available IPTV streams and metadata from open repositories (such as `iptv-org`), continuously checks stream liveness to eliminate dead links, and organizes live channels into a **Netflix-style browsing experience** on Windows. 

Additionally, CorsairCast features a **"Broadcast to Fleet" (Local Wi-Fi Host)** mode, allowing either a Windows PC or an Android device to serve as a private LAN streaming server. Devices connected to the same Wi-Fi can tune in via a private local URL, while the Android app doubles as a **full remote control** for switching channels and adjusting volume on the host.

---

## 2. Goals & Objectives
1. **Zero Dead Channels:** Automatically probe and verify stream availability across all configured API sources before displaying them to the user.
2. **Netflix-Style Discovery (Windows):** Provide a rich, visual, profile- and genre-based browsing interface (e.g., Sci-Fi, Drama, News, Sports) instead of raw M3U text lists.
3. **Private Local Wi-Fi Broadcasting:** Enable one-click local hosting from PC or Android so any device on the same network (phones, tablets, smart TVs, browsers) can watch via a private LAN link without external relays or accounts.
4. **Seamless Android Remote Control:** Turn any Android device running the app into a low-latency remote control for channel switching, volume control, and playback state management.

---

## 3. Target Audience & Personas
* **The Captain (Host User):** Runs CorsairCast on a Windows PC connected to a monitor/TV (or an Android TV box/phone). Manages API sources, scans for live streams, and enables LAN broadcasting.
* **The Crew (Viewer / Remote User):** Uses the Android app or a local browser URL on Wi-Fi to browse live channels, cast/switch what is playing on the main screen, or watch independently on their own device.

---

## 4. Core Features & Requirements

### 4.1. Multi-API Ingestion & Live Broadcast Checker ("The Lookout")
* **Supported Sources:**
  * `iptv-org/iptv` (M3U playlists)
  * `iptv-org/api` & `iptv-org/database` (JSON metadata, logos, categories, countries, languages)
  * `iptv-org/epg` (XMLTV Electronic Program Guide for "Now Playing" info)
  * Custom user-added M3U/JSON API endpoints (e.g., `world_ip_tv` or private lists)
* **Stream Liveness Engine:**
  * **Background Health Checks:** Periodically sends lightweight `HTTP HEAD`/`GET` requests and parses HLS `.m3u8` manifests (verifying valid segment responses and HTTP `200` status).
  * **Status Badges:** Marks channels as `Live` (green), `Buffering/Slow` (amber), or `Dead/Offline` (red/hidden by default).
  * **Auto-Fallback:** If a stream drops mid-broadcast, automatically attempts alternate stream URLs for the same channel ID from the database.
  * **Concurrency Control:** Throttled worker pool (configurable, e.g., 10–30 concurrent checks) to avoid saturating bandwidth or triggering rate limits.

### 4.2. Windows Desktop App ("The Flagship")
* **Netflix-Style UI:**
  * **Hero Banner:** Highlights a featured live broadcast with current EPG program details, logo, and a "Watch Live" button.
  * **Horizontal Genre Rows:** Automatically groups verified live channels by category/profile (e.g., *Sci-Fi*, *Drama*, *Movies*, *Documentary*, *News*, *Sports*, *Kids*, *Music*).
  * **User Profiles:** Support for multiple profiles (e.g., *Main*, *Sci-Fi Buff*, *Family/Kids*), each remembering favorite channels, watch history, hidden categories, and preferred languages/regions.
  * **Language Selector:** All broadcast languages are included by default. The user can pick one or more languages, and every row, search result and the LAN guide then shows only channels broadcasting in them. The choice is remembered.
  * **Search & Filter:** Instant filtering by channel name, country, language, resolution (`1080p`, `720p`), and live status.
* **Built-in Playback Engine:**
  * Powered by an embedded native engine (e.g., `libvlc` or `mpv` / `FFmpeg`) to bypass browser CORS restrictions and handle diverse codecs (HLS/M3U8, MPEG-TS, RTSP).
  * Picture-in-Picture (PiP), fullscreen mode, and keyboard shortcuts.

### 4.3. Local Wi-Fi Broadcast Mode ("Broadcast to Fleet")
* **Host Capabilities (Windows & Android APK):**
  * Toggle **"Start Local Broadcast"** to spin up an embedded local HTTP/WebSocket server on the LAN (e.g., `http://192.168.1.42:8080`).
  * Generates a **QR code** and short local URL for instant access by other devices on the same Wi-Fi.
  * **Optional PIN Protection:** Prevent unauthorized devices on shared Wi-Fi from joining or hijacking the remote.
* **Proxy & CORS Resolution:**
  * The host server acts as a lightweight local stream proxy/relay, resolving upstream CORS headers so standard web browsers on phones/laptops can play streams smoothly without extensions.
* **Local Web Player:**
  * Any device opening the private local link receives a responsive web player to watch the currently hosted channel or pick a channel from the live-verified guide.

### 4.4. Android APK ("The Quartermaster" — Remote & Mobile Host)
* **Dual Operating Modes:**
  1. **Remote Control Mode (Paired to PC/Host):**
     * Auto-discovers CorsairCast hosts on the LAN via mDNS/Zeroconf (or manual IP/QR scan).
     * **Channel Switching:** Tap any channel/genre row on the phone to instantly tune the Windows PC host.
     * **Volume & Playback Controls:** Hardware volume button pass-through or on-screen slider to regulate host volume, mute/unmute, pause/resume, and toggle fullscreen.
  2. **Mobile Watch & Host Mode:**
     * Play any live-verified channel directly on Android (using `ExoPlayer` / `Media3`).
     * Optionally act as the local Wi-Fi broadcast server so other devices on the network can tune in to the Android device's hosted link.

---

## 5. High-Level Technical Architecture

| Layer | Technology / Approach |
| :--- | :--- |
| **Windows Desktop App** | Electron or Tauri (Rust/TypeScript) + React/Tailwind UI + embedded `mpv`/`libvlc` |
| **Android APK** | Kotlin (Native) or Flutter/React Native + `Media3 / ExoPlayer` + foreground service for LAN hosting |
| **Local Server & Proxy** | Lightweight embedded HTTP + WebSocket server (Node/Rust on PC, Ktor/NanoHTTPD on Android) |
| **Discovery & Pairing** | mDNS / Bonjour (`_corsaircast._tcp`) + QR code fallback |
| **Remote Protocol** | WebSocket JSON messages (`SET_CHANNEL`, `SET_VOLUME`, `MUTE`, `GET_STATE`, `CHANNEL_LIST_UPDATE`) |
| **Local Database** | SQLite (stores cached channel metadata, liveness check timestamps, user profiles, and favorites) |

---

## 6. Non-Functional Requirements
* **Security & Privacy:** Strictly LAN-only by default (binds to private RFC1918 subnets `192.168.x.x` / `10.x.x.x`). No external telemetry or cloud account required.
* **Performance:** Cold app start under 3 seconds; remote control command latency (channel switch / volume) under 150ms on local Wi-Fi.
* **Resilience:** Graceful handling of dropped streams, flaky Wi-Fi, and Android background execution limits (persistent notification during LAN hosting).

---

## 7. Phased Roadmap

### Phase 1: MVP — "Set Sail"
* Ingest `iptv-org` M3U playlists and JSON metadata into SQLite.
* Build the background live-check worker to filter out dead streams.
* Add the language selector.
* Create the Windows Netflix-style UI with basic genre rows (*Sci-Fi*, *Drama*, *News*, *Movies*) and working playback.

### Phase 2: Local Broadcast & Remote — "The Fleet"
* Add the embedded local HTTP/WebSocket server and QR code sharing on Windows.
* Build the Android APK remote control (LAN discovery, channel switching, volume slider).
* Add PIN protection for local remote pairing.

### Phase 3: Full Crew Experience — "Open Seas"
* Enable Android APK local hosting mode + mobile playback.
* Add EPG (XMLTV) integration for live "Now & Next" program guides.
* Add multi-user profiles and custom API source management.

---

## 8. Risks & Mitigations
* **Upstream Stream Churn:** Public IPTV links break frequently. *Mitigation:* Scheduled background liveness checks and alternate stream fallback.
* **Geo-blocking / Rights:** Some streams are region-locked. *Mitigation:* Allow filtering by country and display clear messaging that users are responsible for local compliance.
* **Android Battery Optimization:** OS may kill the local server when the screen locks. *Mitigation:* Run the LAN broadcast host as an Android Foreground Service with a persistent status notification.