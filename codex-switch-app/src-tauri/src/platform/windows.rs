use super::{home_dir, AppTarget};
use std::{
    env,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub(crate) mod capture;
pub(super) mod floating;
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub(crate) fn run_powershell(script: &str) -> Result<String, String> {
    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &format!(
                "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);\n{script}"
            ),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if output.status.success() {
        Ok(stdout)
    } else if stderr.is_empty() {
        Err(stdout)
    } else {
        Err(stderr)
    }
}

pub(super) fn data_dir() -> PathBuf {
    // Keep the existing Windows location so upgrades never move profile data.
    env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join("AppData").join("Local"))
        .join("Codex Switch")
}

const DESKTOP_APP_SCRIPT: &str = include_str!("windows/desktop-app.ps1");

fn desktop_command(command: &str) -> Result<String, String> {
    run_powershell(&format!("{DESKTOP_APP_SCRIPT}\n{command}"))
}

pub(super) fn find_app() -> Option<AppTarget> {
    let raw = desktop_command(
        "Get-CodexDesktopTargets | Select-Object -First 1 -Property name,target | ConvertTo-Json -Compress",
    ).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    Some(AppTarget {
        name: value.get("name")?.as_str()?.to_owned(),
        target: value.get("target")?.as_str()?.to_owned(),
    })
}

pub(super) fn app_is_running() -> Result<bool, String> {
    let raw = desktop_command("@(Get-CodexDesktopProcesses).Count")?;
    raw.parse::<u32>()
        .map(|count| count != 0)
        .map_err(|error| format!("Unable to verify Codex exit: {error}"))
}

pub(super) fn stop_app() -> Result<String, String> {
    desktop_command("Stop-CodexDesktop")
}

pub(super) fn start_app(app: &AppTarget) -> Result<String, String> {
    let target = app.target.replace('\'', "''");
    let raw = desktop_command(&format!("Start-CodexDesktop -Target '{target}'"))?;
    let result: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|error| format!("Invalid desktop activation result: {error}"))?;
    let pid = result
        .get("processId")
        .and_then(|value| value.as_u64())
        .filter(|pid| *pid > 0)
        .ok_or("Windows did not confirm a desktop application process.")?;
    Ok(format!(
        "App started: {} -> {} (PID {}).",
        app.name, app.target, pid
    ))
}

pub(super) fn open_path(path: &Path) -> Result<(), String> {
    Command::new("explorer.exe")
        .arg(path)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to open {}: {e}", path.display()))
}

pub(super) fn open_url(url: &str) -> Result<(), String> {
    open_path(Path::new(url))
}

pub(super) fn cli_command() -> Command {
    let mut command =
        if let Some(path) = env::var_os("CODEX_SWITCH_CODEX_CLI").filter(|v| !v.is_empty()) {
            Command::new(path)
        } else {
            Command::new("codex.cmd")
        };
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

pub(super) fn terminate_process(process_id: u32) {
    if process_id <= 1 || process_id == std::process::id() {
        return;
    }
    let _ = Command::new("taskkill.exe")
        .args(["/PID", &process_id.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output();
}

pub(super) fn system_proxy() -> Option<String> {
    run_powershell("$p=Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; if ($p.ProxyEnable -eq 1) { [string]$p.ProxyServer }").ok()
}
