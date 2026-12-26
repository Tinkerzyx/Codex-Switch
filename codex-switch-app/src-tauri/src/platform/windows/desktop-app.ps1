# Discover current-user registrations, never a versioned WindowsApps path.
function Get-CodexDesktopTargets {
    $override = [Environment]::GetEnvironmentVariable('CODEX_SWITCH_APP_PATH')
    if (-not [string]::IsNullOrWhiteSpace($override)) {
        $path = [IO.Path]::GetFullPath($override)
        if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or [IO.Path]::GetFileName($path) -notmatch '^(ChatGPT|Codex)\.exe$') {
            throw 'CODEX_SWITCH_APP_PATH must point to an existing ChatGPT.exe or Codex.exe.'
        }
        return [pscustomobject]@{ name=[IO.Path]::GetFileNameWithoutExtension($path); target=$path; executable=$path; packageRoot=''; aumid=''; priority=-1 }
    }
    $startApps = @()
    try { $startApps = @(Get-StartApps -ErrorAction Stop) } catch { }
    $packages = @()
    try { $packages = @(Get-AppxPackage -ErrorAction Stop | Where-Object { $_.Name -in @('OpenAI.Codex','OpenAI.ChatGPT','OpenAI.ChatGPT-Desktop') }) } catch { }
    $results = @()
    foreach ($package in $packages) {
        try { $manifest = Get-AppxPackageManifest -Package $package.PackageFullName -ErrorAction Stop } catch { continue }
        $choices = @()
        foreach ($entry in $manifest.Package.Applications.Application) {
            $relative = ([string]$entry.Executable).Replace('/', '\')
            if ([IO.Path]::GetFileName($relative) -notmatch '^(ChatGPT|Codex)\.exe$') { continue }
            $id = [string]$entry.Id
            if ($id -match '(?i)skydive|nativehost|commandrunner') { continue }
            $aumid = [string]$package.PackageFamilyName + '!' + $id
            $menu = @($startApps | Where-Object { $_.AppID -eq $aumid } | Select-Object -First 1)
            $visual = @($entry.ChildNodes | Where-Object { $_.LocalName -eq 'VisualElements' } | Select-Object -First 1)
            $display = if ($menu.Count) { [string]$menu[0].Name } elseif ($visual.Count) { [string]$visual[0].DisplayName } else { '' }
            $score = if ($display -in @('ChatGPT','Codex')) { 3 } elseif ($id -eq 'App') { 2 } else { 1 }
            $executable = [IO.Path]::GetFullPath((Join-Path $package.InstallLocation $relative))
            $root = [IO.Path]::GetFullPath([string]$package.InstallLocation).TrimEnd('\') + '\'
            if (-not $executable.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { continue }
            $choices += [pscustomobject]@{ name=$(if ($display -and $display -notlike 'ms-resource:*') { $display } else { $package.Name }); target=('shell:AppsFolder\' + $aumid); executable=$executable; packageRoot=$root; aumid=$aumid; score=$score; priority=$(if ($package.Name -eq 'OpenAI.Codex') { 0 } else { 1 }) }
        }
        $ranked = @($choices | Sort-Object score -Descending)
        if ($ranked.Count -and (@($ranked | Where-Object { $_.score -eq $ranked[0].score }).Count -eq 1)) { $results += $ranked[0] }
    }
    # Package discovery works even when the Start-menu shortcut is missing.
    if (-not $results.Count) {
        foreach ($entry in $startApps) {
            if ($entry.Name -notin @('ChatGPT','Codex') -or $entry.AppID -notmatch '^OpenAI\.(Codex|ChatGPT(?:-Desktop)?)_[^!]+![^!]+$') { continue }
            $results += [pscustomobject]@{ name=[string]$entry.Name; target=('shell:AppsFolder\' + $entry.AppID); executable=''; packageRoot=''; aumid=[string]$entry.AppID; priority=$(if ($entry.AppID -like 'OpenAI.Codex_*') { 0 } else { 1 }) }
        }
    }
    $results | Sort-Object priority,target
}

function Get-CodexProcessApplicationId([int]$ProcessId) {
    Initialize-CodexDesktopActivation
    try { [CodexSwitch.DesktopActivation]::ApplicationId($ProcessId) } catch { $null }
}

function Test-CodexDesktopProcess($Process, $Targets) {
    if ($Process.Id -eq $PID) { return $false }
    # Standalone Codex CLIs also write the login files during profile switching.
    if ($Process.ProcessName -ieq 'codex') { return $true }
    if ($Process.ProcessName -ine 'ChatGPT') { return $false }
    foreach ($app in $Targets) {
        if ($Process.Path -and $app.executable -and $Process.Path -ieq $app.executable) { return $true }
        if ($Process.Path -and $app.packageRoot -and $Process.Path.StartsWith($app.packageRoot, [StringComparison]::OrdinalIgnoreCase)) { return $true }
        # An app left running through a Store update may retain its old versioned path.
        if ($app.aumid -and (Get-CodexProcessApplicationId $Process.Id) -eq $app.aumid) { return $true }
    }
    return $false
}

function Get-CodexDesktopProcesses {
    $targets = @(Get-CodexDesktopTargets)
    @(Get-Process -Name ChatGPT,Codex -ErrorAction SilentlyContinue | Where-Object { Test-CodexDesktopProcess $_ $targets } | Sort-Object Id -Unique)
}

function Stop-CodexDesktop {
    $targets = @(Get-CodexDesktopTargets)
    foreach ($process in @(Get-CodexDesktopProcesses)) {
        # Recheck identity before using a PID; never kill the switcher's parent tree.
        $current = Get-Process -Id $process.Id -ErrorAction SilentlyContinue
        if ($current -and (Test-CodexDesktopProcess $current $targets)) { Stop-Process -Id $current.Id -Force -ErrorAction SilentlyContinue }
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    do {
        $remaining = @(Get-CodexDesktopProcesses)
        if (-not $remaining.Count) { return 'Codex stopped. Verified desktop/CLI process count: 0.' }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Codex is still running; login files were not changed.'
}

function Initialize-CodexDesktopActivation {
    if ('CodexSwitch.DesktopActivation' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
namespace CodexSwitch {
    [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IApplicationActivationManager {
        [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, uint options, out uint processId);
        [PreserveSig] int ActivateForFile([MarshalAs(UnmanagedType.LPWStr)] string appId, IntPtr items, [MarshalAs(UnmanagedType.LPWStr)] string verb, out uint processId);
        [PreserveSig] int ActivateForProtocol([MarshalAs(UnmanagedType.LPWStr)] string appId, IntPtr items, out uint processId);
    }
    public static class DesktopActivation {
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern int GetApplicationUserModelId(IntPtr process, ref uint length, StringBuilder value);
        [DllImport("ole32.dll", PreserveSig=false)] static extern void CoCreateInstance(ref Guid clsid, IntPtr outer, uint context, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IApplicationActivationManager manager);
        public static string ApplicationId(int pid) {
            using (var process = System.Diagnostics.Process.GetProcessById(pid)) {
                uint length = 0;
                int error = GetApplicationUserModelId(process.Handle, ref length, null);
                if (error == 15703) return null; // Unpackaged process.
                if (error != 122) throw new System.ComponentModel.Win32Exception(error);
                var value = new StringBuilder((int)length);
                error = GetApplicationUserModelId(process.Handle, ref length, value);
                if (error != 0) throw new System.ComponentModel.Win32Exception(error);
                return value.ToString();
            }
        }
        public static uint Activate(string appId) {
            var clsid = new Guid("45ba127d-10a8-46ea-8ab7-56ea9078943c");
            var iid = typeof(IApplicationActivationManager).GUID;
            IApplicationActivationManager manager;
            // Keep activation arguments alive after this short-lived helper exits.
            CoCreateInstance(ref clsid, IntPtr.Zero, 4, ref iid, out manager);
            try { uint pid; Marshal.ThrowExceptionForHR(manager.ActivateApplication(appId, null, 2, out pid)); return pid; }
            finally { Marshal.FinalReleaseComObject(manager); }
        }
    }
}
'@ -ErrorAction Stop
}

function Wait-CodexDesktopWindow($App) {
    # Electron may hand activation to an existing instance and immediately exit
    # the PID returned by Windows. Confirm the actual registered window owner.
    for ($attempt=0; $attempt -lt 60; $attempt++) {
        foreach ($candidate in @(Get-Process -Name ChatGPT,Codex -ErrorAction SilentlyContinue)) {
            if ($candidate.MainWindowHandle -eq [IntPtr]::Zero) { continue }
            if ($App.aumid) {
                if ((Get-CodexProcessApplicationId $candidate.Id) -ne $App.aumid) { continue }
            } elseif ($candidate.Path -ine $App.executable) { continue }
            return $candidate
        }
        Start-Sleep -Milliseconds 100
    }
    throw 'Windows accepted activation, but no matching ChatGPT/Codex desktop window appeared.'
}

function Start-CodexDesktop([string]$Target) {
    $app = @(Get-CodexDesktopTargets | Where-Object { $_.target -eq $Target } | Select-Object -First 1)
    if (-not $app.Count) { throw 'The desktop app registration changed. Discover the installed app again before launching.' }
    $app = $app[0]
    if ($app.aumid) {
        Initialize-CodexDesktopActivation
        $activatedId = [CodexSwitch.DesktopActivation]::Activate($app.aumid)
    } else {
        $activatedId = (Start-Process -FilePath $app.executable -PassThru).Id
    }
    if (-not $activatedId) { throw 'Windows did not return a desktop application process ID.' }
    $process = Wait-CodexDesktopWindow $app
    [pscustomobject]@{ name=$app.name; target=$app.target; processId=$process.Id; activationProcessId=$activatedId } | ConvertTo-Json -Compress
}
