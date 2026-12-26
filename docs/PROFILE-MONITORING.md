# Per-profile quota monitoring

Each card has a Lucide Monitor / Monitor Off button immediately before its configuration button. Monitoring defaults to off and persists per profile in the main webview's local storage. Active account status does not enable monitoring.

- Disabled: refresh every 60 seconds; no activity dot or usage-change notification.
- Enabled: refresh every 10 seconds, with a one-second pulse on the monitor button after each refresh. The first valid sample establishes a baseline. A subsequent decrease in the five-hour remaining quota records its detection time and sends one notification with the account name and old/new quota.
- The dot is green for under one minute, yellow from one to under five minutes, blue from five to under ten minutes, and gray after ten minutes or before any decrease. Dot colors update every second. Unchanged samples, errors, and quota increases do not trigger notifications. Re-enabling monitoring clears the baseline and dot age; restarting establishes a fresh baseline while preserving the previous dot age.

Switching accounts and login flows pause periodic polling. Per-profile requests are deduplicated. Multiple monitored profiles can enqueue requests on the same tick; existing backend session locks can delay completion beyond ten seconds.

macOS uses UserNotifications with a retained foreground presentation delegate. Enabling monitoring requests alert permission; denial is shown in a toast. Notification permission, banner settings, and Focus remain controlled by macOS. Windows uses the Tauri notification plugin; native Windows build/notification acceptance must be performed on Windows.

Regression checks cover timing boundaries, default/changed monitor selection independent of Active status, duplicate requests, baseline sampling, unchanged/missing/increased quota, and notification suppression after disabling monitoring.
