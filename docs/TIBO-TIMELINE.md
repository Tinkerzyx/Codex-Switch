# Tibo 最新 post 的获取与故障排查

2026-12-02 在 Windows 复现了两端共享的来源问题：原首选 `x.noodl3.net/thsottiaux` 返回 HTTP 421；备用 X syndication 时间线返回 HTTP 200，但其中最大 post ID 为 `1991291685343760850`，实际发布日期是 2025-11-19。旧逻辑以“能解析”为成功条件，前端失败时继续显示缓存，且首次启动内置了旧 post，所以界面看起来长期不更新。

新版使用 `nitter.cf`、`teapaw.org` 的公开 RSS（运营方在 [项目说明](https://github.com/4cuck/teapawt) 中公布）。每轮并行核对两个来源并按 post ID 选最新一条；保留每个来源中目标作者的历史消息用于现有 24 小时 reset 提示。RSS 无近期内容时再尝试原 HTML 来源，不把第一个 HTTP 200 当作最新证明。

- 按 `dc:creator` 和 post 链接同时确认作者；只显示作者自己的文本，不把转推或引用内容当作本人新 post。
- 发布日期从 X snowflake ID 还原为 UTC，忽略超过本机时间 5 分钟的未来内容；保留正常的几分钟时钟偏差。
- 若所有可用来源最新 post 都超过七天，返回 `stale: true`，界面显示“较早消息”。这只是对消息年龄的提示，不表示账号必须每天发布。
- 获取失败时，有旧消息就标记“缓存”，无缓存就显示暂时无法获取。去掉内置旧消息；旧时间线不能覆盖较新的缓存。跨年旧消息显示年份。
- 每五分钟刷新，启用显示时刷新，网络重连和长时间恢复到前台时补刷。同一界面的并发触发共用一次请求；隐藏滚动条后仍保留 reset 提示轮询。
- HTTP 复用 Windows/macOS 系统代理设置，单次连接最多 5 秒、单次请求最多 10 秒，限制响应体大小。公共来源可能限流或暂时不可用，此时保留明确标记的缓存并继续重试。

检查本机数据目录中的 `diagnostics/tibo-timeline.json`：包含版本、查询时间、每个来源的成功/错误、最新 post 的日期和链接，以及最终选用的来源。最新 post 的发帖时间与本次检查时间分别记录，不混为一谈。

本次修复后的真实 Rust 联网验证获得 `2127647342405054646`（2026-12-01 06:13:50 UTC），两个 RSS 来源一致，`stale: false`。此 ID 是验证记录，不是程序内置消息。后续数据持续由网络获取。普通 CI 使用本地 HTTP 模拟服务测试成功旧快照、503 与新来源竞争；真实联网 smoke test 按需执行：

```powershell
$env:CODEX_SWITCH_DATA_DIR = '<disposable-test-directory>'
cargo test --locked --lib latest_tibo_post_live_fetch --manifest-path codex-switch-app/src-tauri/Cargo.toml -- --ignored --nocapture
```

## macOS 合并前验证（2026-12-01，太平洋时间）

核对 PR #5 的源码提交 `4e4c382966e400654e43152bfa83a9d56f9569f2`：

- `npm ci` 成功；前端与发布脚本 43 个测试通过。
- 使用临时 CODEX_HOME 与 CODEX_SWITCH_DATA_DIR 执行 Rust 单元测试：33 个通过，1 个真实联网测试默认忽略；显式运行该联网测试通过。
- 本机真实联网取得 `2127647342405054646`，发布时间 2026-12-01 06:13:50 UTC。此项验证公开来源本次能返回近期消息，不保证公共镜像与 X 实时完全一致。
- [三平台 CI](https://github.com/Tinkerzyx/Codex-Switch/actions/runs/46740610704) 全部成功，包含 Windows NSIS、macOS ARM64 和 Intel 安装产物。
- 安装上述 CI 的 ARM64 1.8.2 产物，签名完整性校验通过；其测试合并提交 `97cc0c02a0eb9201b05707423ae8ea3ecda89366` 的源码 tree 与本地被测提交一致。复用该构建，没有再次编译或改变版本。
- 替换应用前备份原应用与 Profile 数据，逐文件 SHA-256 核对 Profile 数据未变；安装后的版本为 1.8.2，应用进程已启动。
- 原生界面控制工具多次超时，尚未完成安装后资讯栏的界面验收；不能将启动进程或 Rust 联网测试视为界面验收通过。此次未重新切换真实账号。
