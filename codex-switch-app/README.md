# Codex Switch App

This directory contains the shared Tauri 2 desktop app for Windows and macOS. Windows is the existing supported platform; macOS is a beta port requiring real-account acceptance testing.

## Requirements

- Node.js 24 (CI pins 24.18.0)
- Rust (CI pins 1.97.1)
- Windows: MSVC build tools and WebView2 Runtime
- macOS: macOS 14+, Xcode Command Line Tools; build natively for Apple Silicon or Intel

## Development

```powershell
npm ci
npm test
npm run dev
```

## Build

```powershell
npm run version:check
npm run build
```

Outputs:

```text
src-tauri/target/release/codex-switch-app.exe
src-tauri/target/release/bundle/nsis/Codex Switch_<version>_x64-setup.exe
src-tauri/target/release/bundle/macos/Codex Switch.app
src-tauri/target/release/bundle/dmg/*.dmg
```

## Notes

Local `npm run build` allocates the next version and synchronizes npm, Cargo, Tauri, and lock metadata. Numbering carries at nine: `1.7.9 -> 1.8.0`, `1.9.9 -> 2.0.0`. All platform artifacts in one release use the same version and commit. CI uses `npm run build -- --ci`, checks the assigned version, and does not install on the user's computer.

On Windows the local build then silently uninstalls/reinstalls the app, backs up profile data outside the installation directory, verifies retained files by SHA-256, checks the installed executable version, and starts the app. The profile data location remains `%LOCALAPPDATA%\Codex Switch`.

Web sessions are maintained at startup and every six hours on both platforms. Referenced profiles retain their cookies, local storage, IndexedDB and login data. Windows removes an explicit list of WebView2 cache directories; macOS uses WebKit's disk/memory-cache API and removes unused native stores before deleting their local markers. Active windows, pending logins/recovery and the 60 seconds after a window closes are protected. Deleting a profile or canceling a login schedules retries. Unreadable metadata cancels cleanup, and links and unknown directories are skipped. Counters are in `diagnostics/web-session-cleanup.json`; native WebKit byte totals are not estimated. The Windows installer uses `--cleanup-web-sessions` before its profile backup; macOS maintenance starts inside the running event loop. See [shared policy and macOS acceptance checks](../docs/WEB-SESSION-MAINTENANCE.md).

On macOS, use `bash ../scripts/install-macos.sh '/absolute/path/to/Codex Switch.app'` to replace the app while retaining the previous app for recovery. Profiles stay in `~/Documents/CodexSwitch`. Existing data in `~/Library/Application Support/com.codexswitch.app` remains there; this verification build uses the requested Documents store without merging or overwriting the two stores. Override either platform's data directory with `CODEX_SWITCH_DATA_DIR`.

Before running Rust tests, set `CODEX_SWITCH_DATA_DIR` to a disposable directory (CI uses `.test-output/runtime`), then run `cargo test --locked --lib --manifest-path src-tauri/Cargo.toml`.

## Structure and shared behavior

- `src-tauri/src/core`: authentication validation and usage parsing, without OS dependencies.
- `src-tauri/src/services`: common HTTP and payment requests, shared with CloudBase.
- `src-tauri/src/storage`: data schema and private credential-file creation.
- `src-tauri/src/platform`: OS paths, application discovery and lifecycle, CLI, proxies, web sessions, and floating windows.
- `src-tauri/src/platform/windows`: Windows-only WebView2 screenshot capture and WinForms floating bar.
- `src-tauri/src/platform/macos.rs`: Mac app paths, exact executable-path process matching, CLI search, and static HTTP/HTTPS system proxies.
- `src-tauri/src/commands.rs` and `src/bridge/platform.js`: frontend platform capability discovery.
- `src-tauri/src/lib.rs`: existing orchestration, extracted incrementally while retaining regression coverage.
- `cloudbase/` at the repository root: one shared server; deploy independently and maintain compatibility with existing clients.

Keep both platforms on `main` and use short-lived `codex/...` branches. Shared changes must pass Windows, Apple Silicon, and Intel CI. `tauri.conf.json` contains common configuration; `tauri.windows.conf.json` and `tauri.macos.conf.json` contain platform overrides.

## Data compatibility

Tibo's ticker compares public RSS sources, preserves explicitly labelled cached posts on failure, and retries after reconnect/resume. The same retrieval code runs on Windows and macOS. See [timeline retrieval and diagnostics](../docs/TIBO-TIMELINE.md) for source validation, stale-content handling and the live smoke test.

Codex files use `CODEX_HOME` when set, otherwise the user's `~/.codex`. Valid JSON credentials and optional valid TOML config replace minimum file-size thresholds. Content hashes detect same-size credential changes while waiting for a stable login. Metadata without `schemaVersion` remains compatible as schema 1; newer unknown schemas are rejected. Windows path matching keeps case-insensitive behavior; macOS preserves case and separators.

File-based profiles support `cli_auth_credentials_store = "file"` (including the default when absent). Explicit `keyring`, `auto`, and `ephemeral` modes are detected and rejected before switching. The app does not change the credential-store setting. Native Keychain integration is a later compatibility milestone.

The active profile is resolved from the desktop's actual credential identity. The saved active name is only a hint for verified aliases of the same account. A stale migrated label cannot skip a requested account switch or cause the desktop credentials to overwrite a different profile. Unmatched source credentials remain in the switch backup instead of being written into the stale source profile.

Do not copy a whole Windows `config.toml` to a Mac: paths, MCP commands, and installed tools are machine-specific. CloudBase installation identity remains device-local. Shared code and releases do not synchronize credentials, web sessions, or purchases between computers.

Never commit credentials, profile data, `.env` files, or signing keys. The embedded CloudBase config contains public routing identifiers only; server credentials stay in the server environment.

## Windows desktop app discovery

Windows resolves the current user's registered `OpenAI.Codex`, `OpenAI.ChatGPT`, or older `OpenAI.ChatGPT-Desktop` package and reads its manifest to identify the main desktop entry. It builds the AUMID from that installation's package family and application ID, without storing a username, package version, publisher suffix, or installation directory. Codex is preferred when both products are installed; auxiliary entries such as Skydive are excluded. Missing Start-menu shortcuts do not prevent manifest-based discovery.

Launching uses Windows application activation and waits for a window owned by the registered application identity. Electron's temporary launcher PID may exit after handing off to an existing instance; this is not treated as a launch failure. Identity matching also handles an existing instance still running from an older Store version. Failures are reported rather than treating an Explorer process as a successful launch. Targets are resolved again after updates or reinstalls. Shutdown checks the registered executable/package location and application identity, preserves unrelated applications named ChatGPT, and also stops Codex CLI writers before profile switching. For an unpackaged installation, `CODEX_SWITCH_APP_PATH` can explicitly point to `ChatGPT.exe` or `Codex.exe`.

## macOS beta acceptance

CI builds both architectures natively. A real Mac with the intended Codex/ChatGPT version still needs to pass:

- Save A, log in to B, switch back to A, verify the actual signed-in account, and restart.
- Cancel or interrupt login/switch, then verify recovery and both profiles.
- Verify usage, five-hour requests, local project preservation, tray and floating bar.
- Exercise sleep/wake, multiple monitors, Retina, case-sensitive volumes, and paths with spaces/Chinese characters.
- Verify CLI discovery when launched from Finder. Use `CODEX_SWITCH_CODEX_CLI` for custom installations and `CODEX_SWITCH_APP_PATH` for a nonstandard target app location.
- Verify login-session isolation. Mac uses per-session WKWebView data-store identifiers (macOS 14+).
- Verify upgrades retain existing profile files.

Shared payment requests and direct QR extraction work on both platforms. Native WebView2 QR screenshots remain Windows-only; Mac uses the browser-payment fallback when a page requires native capture. System proxy discovery supports static HTTP/HTTPS proxies; use proxy environment variables for other arrangements. Native macOS web-session cleanup requires the acceptance checks linked above on a real Mac; native Keychain integration remains a later milestone.

## GitHub builds and releases

`Desktop checks` runs tests and produces preview artifacts on pushes and PRs. Mac app archives use tar.gz to retain executable permissions and symlinks. `Desktop release` builds all three installers and creates one **draft** GitHub Release only after all succeed. A release tag must match the source version. Do not rebuild an already published version; allocate the next version for a new release batch.

Tagged Mac releases require repository secrets `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, and `APPLE_API_KEY_CONTENT`. Manual workflow runs can build ad-hoc signed previews without Apple credentials. Stable distribution needs Apple signing and notarization.

In-app automatic updating is a later milestone: configure updater signing keys and a signed update feed before enabling download and installation. CI artifacts are verification builds, not stable releases.
