# Windows 实现与验收交接：macOS 1.9.0 改动集合

本批基于 main `5bb21aa`（1.8.2），提交到 `codex/windows-handoff-1.9.0`。共享前端和 Rust 业务逻辑已实现，应直接复用；Windows 端完成原生适配、构建和真机验收后再合并 PR，不要另起一套额度解析或监控算法。

## 最终需求（覆盖早期 Active 专属方案）

1. 每张卡片配置按钮左侧放 Lucide Monitor Off / Monitor 切换按钮，默认关闭，按档案独立持久化；Active 胶囊向左让位。关闭监控每 60 秒刷新；开启每 10 秒触发刷新，无论是否 Active。并发请求按档案去重；后端会话锁可能延迟响应。刷新期间监控按钮淡蓝→淡粉→淡蓝脉冲 1 秒，文字样式不变。
2. 只有监控开启的卡片显示五小时百分比前的色点。开启后的首次有效采样建立基准，后续检测到真实额度下降才更新时间并通知。绿：不足 1 分钟；黄：1 至不足 5 分钟；蓝：5 至不足 10 分钟；灰：满 10 分钟或无记录。颜色每秒更新。悬停只显示最近下降的本地 `HH:mm`（如 `22:15`），没有记录不显示提示。
3. 每次检测到下降通知“账号名 额度正在走动”，正文“五小时剩余额度：85% → 84%”。Windows 的 Tauri notification 插件及命令已接入并按 Windows 条件编译；必须在安装后的应用验证通知归属、数字、后台弹出及用户禁用通知的表现。额度不变、增加、失败、监控关闭不能误报；首次开启/重启采样不能把旧变化当作新变化。不要通过消耗真实额度来伪造验收；可用隔离数据/测试桩验证通知。
4. More 移除 Save Current；New Profile 增加默认不勾选的“使用默认浏览器授权”。勾选后备份/保存当前档案，停止桌面端、清除当前 auth 后重启，由桌面端发起默认浏览器登录，稳定有效认证后自动命名存档。取消/超时/失败恢复旧档案。内置登录路径保留。详见 DEFAULT-BROWSER-LOGIN.md；真实完整授权/回滚仍需验收。
5. 侧栏关闭时移出焦点、设置 inert 和不可见；唤出时复位根节点横向滚动，防止空白 Config 和左侧裁切。共享 CSS/JS 修复已包含。Windows 检查同一问题，并视需要让 Windows show_main_window 同样 emit `main-window-revealed`（当前显式 emit 在 macOS 路径）。测试 More 和 Config 各多轮：打开→关闭→关主窗口隐藏到托盘→托盘唤出，确认卡片完整、侧栏不可聚焦、无错位。
6. macOS 的 Accessory、LSUIElement、单击状态栏、单色模板图标和旁边的额度文字是平台专用；Windows 保留现有托盘双击交互，不照搬 Dock/AppKit 行为。不得移动、覆盖或同步用户认证数据。

## Windows 执行

先保护 Windows 自己尚未提交的改动。拉取分支或基于此 PR 建适配分支；若存在 Windows 未上传功能，先比较再合并，禁止覆盖。

```powershell
git fetch origin
git switch --track origin/codex/windows-handoff-1.9.0
cd codex-switch-app
npm ci
npm test
npm run version:check
$env:CODEX_SWITCH_DATA_DIR = Join-Path $env:TEMP 'codex-switch-handoff-tests'
cargo test --locked --lib --manifest-path src-tauri/Cargo.toml
Remove-Item Env:CODEX_SWITCH_DATA_DIR
```

隔离测试目录不可用真实 Profile 目录。继续修改并本地构建时用 `npm run build`，按 AGENTS.md 从 1.9.0 递增到 1.9.1，保持 npm/Cargo/Tauri/lockfile/安装包名一致。CI 构建既定 1.9.0 用 `npm run build -- --ci --bundles nsis`，不会自动安装。NSIS 应在 `codex-switch-app/src-tauri/target/release/bundle/nsis`；在用户授权的 Windows 机器按现有安装脚本静默替换，安装前备份认证/Profile、安装后核对哈希。不要提交真实档案、token、auth.json、config.toml、截图中的认证文本或本地备份。

## 完成标准

- [x] Windows 原生 Rust/前端测试通过，NSIS 生成且版本一致。
- [ ] 至少两个账号独立开关、持久化、10s/60s 路由和 Active 无特殊待遇验收。
- [ ] 色点各时间边界、HH:mm、无记录、恢复灰色验收。
- [ ] 真正安装后的 Windows 通知、关闭监控不通知验收。
- [ ] 内置登录及默认浏览器登录成功/取消/失败恢复验收。
- [ ] More/Config 侧栏关闭及托盘再次唤出多轮无错位。
- [x] 静默升级及重启后 Profile 文件完整，记录哈希核对结果。
- [ ] 在 PR 或对应任务回填 Windows 版本、提交、安装包位置、通过/失败项；失败项修复后重测；两端确认后合入 main。

## macOS 已有证据与限制

1.9.0 ARM64 app/DMG 已构建安装；52 项前端/发布脚本测试通过。交接前 Rust 测试 33 通过，1 项真实联网测试默认忽略（本地 HTTP 模拟服务测试在允许回环端口后通过）。More→关闭→隐藏→菜单栏唤出两轮、Config 同流程一轮，真实原生 UI 自动化通过；第一张卡片配置按钮相对窗口横坐标均为 294，最终截图双列完整。安装及 UI 验证后 profiles 文件与备份逐文件比对无变化。此前监控开关默认状态、位置与 Active 让位已实机检查。

真实额度下降后的 macOS 系统通知横幅、完整默认浏览器授权/回滚、Windows 真机结果不能据此标记通过。Mac 本机不能生成 Windows NSIS；由 Windows CI/原生机器完成。

## Windows 1.9.1 本机验收

基于交接提交 fc51f5a，适配分支 codex/windows-adapt-1.9.1。保留 Windows 桌面应用发现、启动确认和账号身份保护。新登录备份前重新识别当前账号，双击托盘唤出时通知前端复位横向滚动。

- npm 测试 60 项通过，含独立监控、采样边界、刷新调度、登录选项及模拟 More / Config 多轮关闭唤出。Rust 隔离测试 40 项通过，1 项联网测试忽略。
- 安装包位于 codex-switch-app/src-tauri/target/release/bundle/nsis/Codex Switch_1.9.1_x64-setup.exe。静默安装后 2035 个文件哈希一致，运行版本 1.9.1。
- Windows 开始菜单标识 com.codexswitch.app。用 WinRT 测试桩向该标识发送模拟通知，已从该应用通知历史读回 85% → 84%。
- Windows 用户已确认三项实机验收通过：真实浏览器授权、应用后台通知横幅、托盘交互。
- 未单独确认禁用系统通知、内置登录及取消、超时或失败后的恢复。侧栏多轮复位有自动化测试记录。
- 审核时请关注额度刷新异常：部分档案的额度请求返回 401 token_expired，另有档案的额度接口正常但订阅检查超时或缺少网页会话。自动续期及订阅检查与额度查询解耦仍待处理。
