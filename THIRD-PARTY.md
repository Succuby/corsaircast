# Third-party software and data

- **mpv (libmpv-2.dll)**, Windows app only, licensed under the GNU LGPL 2.1 or later. CorsairCast loads it as a separate, replaceable library: put your own build named `libmpv-2.dll` in the install folder to use it instead.
  - Build: [zhongfly/mpv-winbuild](https://github.com/zhongfly/mpv-winbuild), `mpv-dev-lgpl-x86_64-20261222-git-af4a2cd749`
  - Source: [mpv-player/mpv](https://github.com/mpv-player/mpv), commit `af4a2cd749`. The build repository lists the sources of the libraries inside it, including FFmpeg.
- **Channel lists**: [iptv-org](https://github.com/iptv-org), released under the Unlicense.
- **AndroidX Media3 (ExoPlayer)**, **AndroidX Activity**, **Kotlin** and **OkHttp** in the Android app, under the Apache License 2.0.
- **hls.js** and **dash.js**, website only, under the Apache License 2.0 and the BSD 3-Clause License.
- **Tauri**, **React**, **SQLite** and the Rust crates in `desktop/src-tauri/Cargo.lock`, under their own permissive licenses.

Channel names and logos belong to their owners.
