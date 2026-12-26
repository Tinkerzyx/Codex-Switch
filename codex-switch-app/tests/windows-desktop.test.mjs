import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../src-tauri/src/platform/windows/desktop-app.ps1', import.meta.url));
const windows = process.platform === 'win32';
function ps(body) {
  const prefix = `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ErrorActionPreference='Stop'; . '${script.replaceAll("'", "''")}';\n`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', prefix + body], {
    encoding: 'utf8', windowsHide: true, timeout: 20000,
    env: { ...process.env, CODEX_SWITCH_APP_PATH: '' }
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
}
const fixture = `
function Get-AppxPackage { [pscustomobject]@{Name='OpenAI.Codex';PackageFullName='OpenAI.Codex_99.0.0.0_arm64__different';PackageFamilyName='OpenAI.Codex_different';InstallLocation='C:\\Programs\\迁移机器\\OpenAI.Codex_99.0.0.0_arm64__different'} }
function Get-AppxPackageManifest { [xml]'<Package><Applications><Application Id="Skydive" Executable="app/ChatGPT.exe"><VisualElements DisplayName="Skydive"/></Application><Application Id="MainWindow" Executable="app/ChatGPT.exe"><VisualElements DisplayName="ChatGPT"/></Application><Application Id="NativeHost" Executable="app/resources/extension-host.exe"/></Applications></Package>' }
`;

test('Windows discovers a changed publisher suffix, version, architecture and main entry without Start-menu registration', { skip: !windows }, () => {
  const result = ps(fixture + `function Get-StartApps { throw 'missing shortcut' }; @(Get-CodexDesktopTargets) | ConvertTo-Json -Compress`);
  const app = Array.isArray(result) ? result[0] : result;
  assert.equal(app.target, 'shell:AppsFolder\\OpenAI.Codex_different!MainWindow');
  assert.match(app.executable, /迁移机器/);
  assert.match(app.executable, /arm64/);
});

test('Windows fallback filters auxiliary entries and prefers Codex when standalone ChatGPT is also installed', { skip: !windows }, () => {
  const result = ps(`
function Get-AppxPackage { throw 'manifest unavailable' }
function Get-StartApps { @(
 [pscustomobject]@{Name='ChatGPT';AppID='OpenAI.ChatGPT_other!Desktop'},
 [pscustomobject]@{Name='Skydive';AppID='OpenAI.Codex_new!Skydive'},
 [pscustomobject]@{Name='Codex Switch';AppID='com.codexswitch.app'},
 [pscustomobject]@{Name='ChatGPT';AppID='OpenAI.Codex_new!Desktop'}
) }
@(Get-CodexDesktopTargets) | ConvertTo-Json -Compress
`);
  assert.equal(result.length, 2);
  assert.equal(result[0].target, 'shell:AppsFolder\\OpenAI.Codex_new!Desktop');
});

test('Windows recognizes the older Microsoft Store ChatGPT-Desktop package', { skip: !windows }, () => {
  const result = ps(fixture + `
function Get-StartApps { @() }
function Get-AppxPackage { [pscustomobject]@{Name='OpenAI.ChatGPT-Desktop';PackageFullName='OpenAI.ChatGPT-Desktop_1.2.3.4_x64__other';PackageFamilyName='OpenAI.ChatGPT-Desktop_other';InstallLocation='C:\\Store\\ChatGPT'} }
Get-CodexDesktopTargets | ConvertTo-Json -Compress
`);
  assert.equal(result.target, 'shell:AppsFolder\\OpenAI.ChatGPT-Desktop_other!MainWindow');
});

test('Windows shutdown preserves unrelated same-name apps and the switcher while stopping desktop and CLI writers', { skip: !windows }, () => {
  const result = ps(fixture + `
function Get-StartApps { @() }
function Get-CodexProcessApplicationId { $null }
$app = @(Get-CodexDesktopTargets)[0]
$global:processes = @(
 [pscustomobject]@{Id=101;ProcessName='ChatGPT';Path=$app.executable},
 [pscustomobject]@{Id=202;ProcessName='ChatGPT';Path='C:\\Unrelated\\ChatGPT.exe'},
 [pscustomobject]@{Id=303;ProcessName='codex';Path='C:\\Tools\\codex.exe'},
 [pscustomobject]@{Id=404;ProcessName='codex-switch-app';Path='C:\\Switch\\codex-switch-app.exe'}
)
function Get-Process { param($Name,$Id) if ($Id) { $global:processes | Where-Object Id -eq $Id } else { $global:processes } }
function Stop-Process { param($Id,[switch]$Force) $global:processes = @($global:processes | Where-Object Id -ne $Id) }
$message = Stop-CodexDesktop
[pscustomobject]@{remaining=@($global:processes.Id);message=$message} | ConvertTo-Json -Compress
`);
  assert.deepEqual(result.remaining, [202, 404]);
  assert.match(result.message, /count: 0/);
});

test('Windows recognizes an app still running from a previous Store version by identity', { skip: !windows }, () => {
  const result = ps(fixture + `
function Get-StartApps { @() }
function Get-CodexProcessApplicationId { 'OpenAI.Codex_different!MainWindow' }
$app = @(Get-CodexDesktopTargets)[0]
$process = [pscustomobject]@{Id=101;ProcessName='ChatGPT';Path='C:\\Store\\previous-version\\ChatGPT.exe'}
[pscustomobject]@{matched=(Test-CodexDesktopProcess $process @($app))} | ConvertTo-Json -Compress
`);
  assert.equal(result.matched, true);
});

test('Windows refuses stale cached app identities instead of reporting Explorer startup as success', { skip: !windows }, () => {
  const result = ps(`
function Get-AppxPackage { @() }
function Get-StartApps { @() }
try { Start-CodexDesktop 'shell:AppsFolder\\OpenAI.Codex_old!Removed'; throw 'unexpected success' }
catch { [pscustomobject]@{error=$_.Exception.Message} | ConvertTo-Json -Compress }
`);
  assert.match(result.error, /registration changed/);
});

test('Windows confirms the real window after a transient Electron launcher hands off to an existing instance', { skip: !windows }, () => {
  const result = ps(fixture + `
function Get-StartApps { @() }
$app = @(Get-CodexDesktopTargets)[0]
$global:fakeExecutable = $app.executable
function Get-CodexProcessApplicationId { param($ProcessId) if ($ProcessId -eq 202) { 'OpenAI.Codex_different!MainWindow' } else { 'OpenAI.Codex_different!Skydive' } }
function Get-Process { @(
 [pscustomobject]@{Id=101;Path=$global:fakeExecutable;MainWindowHandle=[IntPtr]::Zero},
 [pscustomobject]@{Id=303;Path=$global:fakeExecutable;MainWindowHandle=[IntPtr]3},
 [pscustomobject]@{Id=202;Path='C:\\Store\\previous-version\\ChatGPT.exe';MainWindowHandle=[IntPtr]2}
) }
$owner = Wait-CodexDesktopWindow $app
[pscustomobject]@{windowOwner=$owner.Id} | ConvertTo-Json -Compress
`);
  assert.equal(result.windowOwner, 202);
});
