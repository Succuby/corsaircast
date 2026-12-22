# CorsairCast

Live TV for your own ship: browse public channels on a Windows PC, share them over your home Wi-Fi, and use an Android phone as the remote.

> **Status: in development.** There is no app to download yet. The video test in [spikes/m0-video](spikes/m0-video) works, and the first real version is being built.

## What it will do

- **Only channels that answer.** CorsairCast tests streams in the background and hides the dead ones.
- **Every language, your pick.** All broadcast languages are included. A language selector trims the list to the ones you choose.
- **Browse by genre.** Rows of news, films, series, sport, documentaries, kids and more, instead of a raw playlist.
- **Broadcast to Fleet.** Share to phones, tablets and browsers on the same Wi-Fi with a link or QR code, protected by a PIN.
- **Phone as remote.** Change channel, volume and playback from the Android app, or watch on the phone itself.
- **Private.** No account, no telemetry, home network only.

## Roadmap

1. **Set Sail:** channel list, stream checker, language selector and playback on Windows
2. **The Fleet:** Wi-Fi sharing, web player and Android remote
3. **Open Seas:** Android playback and hosting, programme guide, profiles, custom sources

The full requirements are in [PRD.md](PRD.md).

## Where the channels come from

Channel lists and metadata come from the community-run [iptv-org](https://github.com/iptv-org) project. CorsairCast does not host or store any video. Streams belong to their broadcasters, some are limited to certain countries, and you are responsible for following the rules where you live.

CorsairCast is an independent project, not affiliated with iptv-org or with any broadcaster or company of a similar name.

## License

[MIT](LICENSE)
