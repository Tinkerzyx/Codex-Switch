# Windows 2.1.1 本地验证

同步来源：`origin/codex/relay-ui-2.1.0`，提交 `7fb0467`。当前 Windows 工作分支从 `36e677f` 快进至该提交，本地原有未提交文件保留。未推送、合并远端 PR、打标签或触发 GitHub CI。

## Windows 适配与测试

- 复用 2.1.0 的中转站档案隔离、四字段用量查询、改名、卡片操作和收缩界面。
- Wry 0.55.1 WebView2 初始化仅在 `visible && focused` 时调用 `MoveFocus`，避免隐藏探测窗口请求初始键盘焦点。保留 Windows 托盘、桌面发现和安装实现。
- Node 测试：69 通过，0 失败，0 跳过，包括 Windows 桌面应用发现、进程识别和窗口恢复。
- 最终 2.1.1 源码 Windows 原生 Rust 测试：55 通过，0 失败，1 个真实资讯联网测试默认忽略。测试使用临时 `CODEX_HOME` 和 `CODEX_SWITCH_DATA_DIR`，覆盖中转站往返、取消恢复、失败回滚、档案改名与模拟用量服务。
- `git diff --check` 通过。构建有既有 `primary_left` 未使用及 macOS bundle identifier 提示，无构建失败。

## 构建和升级

执行 `node scripts/build.mjs --bundles nsis`，从 2.1.0 自动递增至 2.1.1，同步 npm/Cargo/Tauri 及锁文件，并传入 `CSW_RELEASE_VERSION`。

安装包：`codex-switch-app/src-tauri/target/release/bundle/nsis/Codex Switch_2.1.1_x64-setup.exe`（4,019,784 字节）。

SHA256：`7CEA3E44CD6742220D1E99FF871BF2B5AA00C7FE3EEBF51977B2A3349FA48A54`。

安装脚本完成旧版 1.9.4 静默卸载、新版安装和启动。注册表 DisplayVersion 与安装后 EXE ProductVersion 均为 2.1.1。备份位于 `C:\Users\Home\AppData\Local\Codex Switch Backups\upgrade-2.1.1-20261230-044946-445`，1604 个受保护数据文件通过摘要校验。官方桌面 `auth.json`、`config.toml` 的存在状态与摘要在升级前后相同。

安装前维护删除 0 个未引用会话、14 个允许清理的缓存目录，回收 22.96 MB，0 项延后；档案与登录数据已保留。

## 验证边界

已在安装后的 Windows 程序查看主界面和已有卡片，打开新建弹窗，核对内部登录默认选择、默认浏览器和中转站三路入口；选择中转站立即出现文本框，多行合成配置可输入。合成内容未导入真实档案。

真实中转站令牌余额查询、真实官方账号切换和授权、隐藏联网 WebView 创建期间的焦点稳定性，以及交接清单的完整托盘/重启/拖动验收，未作为本次通过项。资讯栏当前存在上游连接失败或 HTTP 403，使用明确标注的缓存内容。
