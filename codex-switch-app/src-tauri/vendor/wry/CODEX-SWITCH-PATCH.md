This copy is Wry 0.55.1 from crates.io. Its original MIT and Apache licenses are included.

The macOS backend includes the focus guards from https://github.com/tauri-apps/wry/pull/1866. Initial keyboard focus and application activation are requested only for a visible, focused webview. Hidden subscription and usage probes therefore leave the editor focus intact.

The Windows WebView2 backend also requires both `visible` and `focused` before its initial `MoveFocus` call. Hidden subscription and usage probes cannot request initial keyboard focus, even if their caller leaves the focus default enabled. Explicit focus and normal visible login windows retain their existing behavior.

The remaining source and dependencies are unchanged. Remove these guards when the application moves to a compatible Tauri release containing equivalent fixes.
