# CorsairCast

Live TV for your own ship: browse public channels on a Windows PC, share them over your home Wi-Fi, and use an Android phone as the remote.

> **Status: early release.** The Windows app works. The Android app and Wi-Fi sharing come next.

## Download

**[CorsairCast-Setup.exe](https://github.com/Succuby/corsaircast/releases/latest)** for Windows 10 and 11, 35 MB, no admin needed.

The installer is not code-signed, so Windows may warn about an unknown publisher. Compare the SHA-256 on the release page with your file before you run it.

## What works today (Windows)

- **Only channels that answer.** CorsairCast fetches a real piece of video from every stream in the background and hides the dead ones.
- **Every language, your pick.** The language selector trims everything to the languages you choose, and checks those channels first.
- **Browse by genre.** News, films, drama, sci-fi, sport, documentaries, kids and more, plus favourites and recently watched.
- **Search and filter** by name, country, language and picture quality.
- **Spare streams.** If a stream fails, the next one for that channel is tried automatically.
- **Private.** No account and no telemetry. Your choices stay on your PC.

## What comes next

1. **The Fleet:** share to phones, tablets and browsers on the same Wi-Fi with a link or QR code and a PIN, and use an Android phone as the remote
2. **Open Seas:** Android playback and hosting, programme guide, profiles, custom sources

The full requirements are in [PRD.md](PRD.md).

## Build it yourself

You need Node.js 22, Rust (MSVC) and Windows 10 or 11.

1. Download an LGPL `mpv-dev` build ([THIRD-PARTY.md](THIRD-PARTY.md) names the one we use) and put its `libmpv-2.dll` in `desktop/src-tauri/vendor/`.
2. In `desktop/`, run `npm install`, then `npm run tauri build`.

The tests run with `cargo test` in `desktop/src-tauri/`, after one `npm run build`.

## Where the channels come from

Channel lists and metadata come from the community-run [iptv-org](https://github.com/iptv-org) project. CorsairCast does not host or store any video. Streams belong to their broadcasters, some are limited to certain countries, and you are responsible for following the rules where you live. Adult channels, channels on the iptv-org blocklist and streams without channel details are left out.

Checking a channel and showing its logo contacts that broadcaster's or image host's server directly, just like opening its website.

CorsairCast is an independent project, not affiliated with iptv-org or with any broadcaster or company of a similar name.

## License

[MIT](LICENSE). Bundled software is listed in [THIRD-PARTY.md](THIRD-PARTY.md).
