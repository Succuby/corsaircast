# CorsairCast

Live TV for your own ship: browse and watch public channels on a Windows PC or an Android phone. Sharing over home Wi-Fi and using the phone as a remote are planned.

> **Status: early release.** The Windows and Android apps work. Wi-Fi sharing and the phone remote come next.

## Download

- **[CorsairCast-Setup.exe](https://github.com/Succuby/corsaircast/releases/tag/v0.1.0)** for Windows 10 and 11, 35 MB, no admin needed.
- **[CorsairCast.apk](https://github.com/Succuby/corsaircast/releases/tag/android-v0.1.0)** for Android 10 and newer, 1.6 MB.

The Windows installer is not code-signed, so Windows may warn about an unknown publisher. Compare the SHA-256 on the release page with your file before you run it.

## What works today

- **Only channels that answer.** CorsairCast fetches a real piece of video from every stream in the background and hides the dead ones.
- **Every language, your pick.** The language selector trims everything to the languages you choose, and checks those channels first.
- **Browse by genre.** News, films, drama, sci-fi, sport, documentaries, kids and more, plus favourites and recently watched.
- **Search and filter** by name, country, language and picture quality.
- **Spare streams.** If a stream fails, the next one for that channel is tried automatically.
- **Private.** No account and no telemetry. Your choices stay on your device.

### On Android

- Channels are checked only while the app is open. Checking the whole list downloads about 0.6 GB, so it pauses on mobile data unless you allow it. Pick your languages to check those channels first.
- The phone's Back button, volume keys and full screen work as you would expect.
- It has been tested on an Android 16 emulator, not yet on many real phones. Please open an issue if something is off on yours.

### In the browser

- The same interface also builds as a website. The browser does the checking and playing itself, with no server in between, so no video is relayed.
- Browsers may not open plain-http streams on a custom port or streams that need a Referer header, so about 1,200 of 11,500 channels are marked "App only".
- On phones, checking starts only when you press the button, because it can use a lot of data.

## What comes next

1. **The Fleet:** share to phones, tablets and browsers on the same Wi-Fi with a link or QR code and a PIN, and use the Android app as the remote
2. **Open Seas:** hosting from Android, programme guide, profiles, custom sources

The full requirements are in [PRD.md](PRD.md).

## Build it yourself

You need Node.js 22, Rust (MSVC) and Windows 10 or 11.

1. Download an LGPL `mpv-dev` build ([THIRD-PARTY.md](THIRD-PARTY.md) names the one we use) and put its `libmpv-2.dll` in `desktop/src-tauri/vendor/`.
2. In `desktop/`, run `npm install`, then `npm run tauri build`.

For Android you need the Android SDK (platform 36) and Java 17 or newer. Run `npm run build` in `desktop/`, then `gradlew :app:assembleDebug` in `android/`.

For the website, run `npm run build:web` in `desktop/` and host the `dist-web` folder.

The tests run with `npm test` in `desktop/`, `cargo test` in `desktop/src-tauri/`, after one `npm run build`, and with `gradlew :app:testDebugUnitTest` in `android/`.

## Where the channels come from

Channel lists and metadata come from the community-run [iptv-org](https://github.com/iptv-org) project. CorsairCast does not host or store any video. Streams belong to their broadcasters, some are limited to certain countries, and you are responsible for following the rules where you live. Adult channels, channels on the iptv-org blocklist and streams without channel details are left out.

Checking a channel and showing its logo contacts that broadcaster's or image host's server directly, just like opening its website.

CorsairCast is an independent project, not affiliated with iptv-org or with any broadcaster or company of a similar name.

## License

[MIT](LICENSE). Bundled software is listed in [THIRD-PARTY.md](THIRD-PARTY.md).
