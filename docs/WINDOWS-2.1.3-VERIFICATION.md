# PR #10 Windows 2.1.3 复验

来源为 `codex/fix-profile-recovery-2.1.2` 的 `cb21a625c898b62d73abe13cc429041f45a2e660`，基于 PR #9 合并后的 main。Windows 在独立分支 `codex/windows-profile-recovery-2.1.3` 快进同步，本机原有未提交文件未加入本次提交。没有额外修改恢复或锁实现。

## 原生测试

- Node：69 通过、0 失败、0 跳过，包含 Windows 桌面发现、进程识别和窗口恢复测试。
- Windows Rust：59 通过、0 失败、1 个真实资讯联网测试默认忽略；在 2.1.2 同步源码和最终 2.1.3 源码上分别通过。
- 新增测试在临时目录验证目录移动后/索引提交后的直接进程退出、新进程恢复、重复读取幂等、缺失索引、冲突目录、外部编辑及损坏记录时保留数据。
- 通道控制线程先后顺序，验证改名期间索引读取等待、删除等待订阅写回、保留其他账号更新，以及删除先完成时刷新不能复活档案。
- 测试覆盖普通写盘失败回滚和官方 auth/config 不受删除影响，测试数据均为合成内容。
- 版本一致性与 `git diff --check` 通过。

## 安装后界面

使用已安装的 2.1.3 EXE，临时设置 `CODEX_SWITCH_DATA_DIR` 和 `CODEX_HOME`，仅创建两个合成中转档案。

通过真实 Windows 界面把 `Windows-Test-A` 改为 `Windows-Renamed-A`，Enter 提交后卡片与设置标题更新；文件系统核对目录和索引改名、config 内容不变、恢复记录清除。打开删除确认框，目标名称正确，点击 Cancel 后两份档案保留。重启隔离应用，卡片仍显示新名及第二份档案。

界面复验结束后已停止隔离进程，恢复以正常数据目录启动已安装程序。没有对真实档案改名或删除。最终 UI 确认删除和真实 10 秒联网监控期间的删除未计为通过项；删除并发与回收流程的证据来自隔离 Rust 测试。

## 构建与数据完整性

执行 `node scripts/build.mjs --bundles nsis`，按规则从 2.1.2 自动递增至 2.1.3，npm、Cargo、Tauri、锁文件及 `CSW_RELEASE_VERSION` 一致。

- 安装包：`codex-switch-app/src-tauri/target/release/bundle/nsis/Codex Switch_2.1.3_x64-setup.exe`。
- 大小：4,053,073 字节。
- SHA256：`FD1BB98078818B32DBF42070A9D7D6A60DCBBDE6C63D420EFBD9DB374A787EFC`。
- 完成旧版 2.1.1 静默卸载、2.1.3 安装和启动；注册表 DisplayVersion 与 EXE ProductVersion 均为 2.1.3。
- 安装脚本备份并校验 1602 个受保护数据文件。界面复验结束后再次核对档案、索引和设置共 8 个文件，均与升级备份一致；官方当前 auth.json/config.toml 的存在状态及摘要与构建前一致。
- 备份：`C:\Users\Home\AppData\Local\Codex Switch Backups\upgrade-2.1.3-20261230-053713-910`。
- 安装前维护清理 0 个未引用会话、14 个允许清理的缓存目录，回收 6.04 MB，0 项延后。

构建仅有既有未使用字段和 macOS identifier 提示。未打标签、未手动触发 GitHub CI；本次任务仅同步复验，PR #10 保持草稿，合并由用户另行指定。Mac 2.1.3 二进制未在 Windows 构建。
