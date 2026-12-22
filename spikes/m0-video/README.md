# M0: video under a web UI

A throwaway test for the riskiest part of CorsairCast: can mpv play live TV in a native window while a transparent web page draws the controls on top of it?

- `src/main.rs` makes a child window for the video and keeps it under the web view.
- `src/mpv.rs` loads `libmpv-2.dll` at run time from beside the exe or from `vendor/`. The DLL is not in this repo.
- `ui/` is the overlay, with six fixed channels.

Build with `cargo build --release`, then run `target/release/corsaircast-m0.exe`.
