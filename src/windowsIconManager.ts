import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import {
  appendLog,
  detectVscodeEdition,
  loadState,
  saveState,
  sha256File,
  TASK_NAME,
  tryCopyFile,
} from './storage';
import { applyTitlebarIcon, revertTitlebarIcon } from './titlebarIcon';
import {
  IconOperationSummary,
  RuntimeContext,
  ScheduleResult,
  ShortcutEntry,
} from './types';

export const WINDOWS_RUN_KEY_VALUE = 'VSCChristmasIconSync';

const JSON_START_MARKER = '<<<VSC_JSON_START>>>';
const JSON_END_MARKER = '<<<VSC_JSON_END>>>';

const WIN32_ASSET_MAP: Record<string, string> = {
  'code.ico': 'vsc_christmas.ico',
  'code_150x150.png': 'code_150x150.png',
  'code_70x70.png': 'code_70x70.png',
};

export type PowershellRunner = (script: string, extraEnv?: Record<string, string>) => string;

export interface WindowsEnvOptions {
  env?: NodeJS.ProcessEnv;
  runtime?: RuntimeContext;
  titlebarIcon?: boolean;
  runPowershell?: PowershellRunner;
  skipShellRefresh?: boolean;
  /** Override executable check for wscript.exe in tests */
  wscriptExists?: boolean;
}

export function resolvePowershellExe(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = env.SystemRoot || 'C:\\Windows';
  const fullPath = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (fs.existsSync(fullPath)) {
    return fullPath;
  }
  return 'powershell.exe';
}

export function defaultRunPowershell(script: string, extraEnv?: Record<string, string>): string {
  const psExe = resolvePowershellExe(process.env);
  const wrapped = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    script,
  ].join('\n');

  return execFileSync(
    psExe,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', wrapped],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    }
  ).trim();
}

export function extractMarkedJson<T>(rawOutput: string): T | null {
  const startIdx = rawOutput.indexOf(JSON_START_MARKER);
  const endIdx = rawOutput.lastIndexOf(JSON_END_MARKER);
  const payload =
    startIdx !== -1 && endIdx > startIdx
      ? rawOutput.slice(startIdx + JSON_START_MARKER.length, endIdx).trim()
      : rawOutput.trim();
  if (!payload) {
    return null;
  }
  return JSON.parse(payload) as T;
}

export function targetExeName(runtime?: RuntimeContext): string {
  return detectVscodeEdition(runtime) === 'insiders' ? 'Code - Insiders.exe' : 'Code.exe';
}

export function findVscodeDirs(runtime?: RuntimeContext, env: NodeJS.ProcessEnv = process.env): string[] {
  const edition = detectVscodeEdition(runtime);
  const exeName = targetExeName(runtime);
  const folderName = edition === 'insiders' ? 'Microsoft VS Code Insiders' : 'Microsoft VS Code';

  const candidates: string[] = [];
  if (runtime?.execPath) {
    candidates.push(path.dirname(runtime.execPath));
  }
  if (runtime?.appRoot) {
    candidates.push(
      path.resolve(runtime.appRoot, '..', '..'),
      path.resolve(runtime.appRoot, '..', '..', '..')
    );
  }
  if (env.LOCALAPPDATA) {
    candidates.push(path.join(env.LOCALAPPDATA, 'Programs', folderName));
  }
  if (env.ProgramFiles) {
    candidates.push(path.join(env.ProgramFiles, folderName));
  }
  if (env['ProgramFiles(x86)']) {
    candidates.push(path.join(env['ProgramFiles(x86)'], folderName));
  }

  const found: string[] = [];
  const seen = new Set<string>();
  for (const dir of candidates) {
    if (!dir) {
      continue;
    }
    const exe = path.join(dir, exeName);
    if (fs.existsSync(exe)) {
      const key = path.resolve(dir).toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        found.push(dir);
      }
    }
  }
  return found;
}

export function findWin32AssetDirs(
  vscodeDirs: string[],
  runtime?: RuntimeContext
): Array<{ root: string; versionId: string; win32Dir: string }> {
  const results: Array<{ root: string; versionId: string; win32Dir: string }> = [];
  const seen = new Set<string>();

  const addIfExists = (root: string, versionId: string, win32Dir: string): void => {
    const key = path.resolve(win32Dir).toLowerCase();
    if (!seen.has(key) && fs.existsSync(win32Dir)) {
      seen.add(key);
      results.push({ root, versionId, win32Dir });
    }
  };

  // Runtime appRoot directly (handles portable, Scoop, custom locations).
  if (runtime?.appRoot) {
    const directRuntimeWin32 = path.join(runtime.appRoot, 'resources', 'win32');
    const inferredRoot = vscodeDirs[0] || path.resolve(runtime.appRoot, '..', '..');
    addIfExists(inferredRoot, 'runtime', directRuntimeWin32);
  }

  for (const root of vscodeDirs) {
    // Standard VS Code layout: <root>/resources/app/resources/win32
    addIfExists(root, 'root', path.join(root, 'resources', 'app', 'resources', 'win32'));

    // Versioned layout: <root>/<versionHash>/resources/app/resources/win32
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'resources') {
        continue;
      }
      const win32Dir = path.join(root, entry.name, 'resources', 'app', 'resources', 'win32');
      addIfExists(root, entry.name, win32Dir);
    }
  }

  return results;
}

export function discoverWindowsVscodeShortcuts(opts?: WindowsEnvOptions): ShortcutEntry[] {
  const runPs = opts?.runPowershell || defaultRunPowershell;
  const exeName = targetExeName(opts?.runtime);
  const psScript = `
$targetExe = $env:VSC_TARGET_EXE_NAME
$wsh = New-Object -ComObject WScript.Shell
$candidates = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('CommonDesktopDirectory'),
  (if ($env:OneDrive) { Join-Path $env:OneDrive 'Desktop' }),
  (if ($env:OneDriveCommercial) { Join-Path $env:OneDriveCommercial 'Desktop' }),
  (if ($env:OneDriveConsumer) { Join-Path $env:OneDriveConsumer 'Desktop' }),
  (if ($env:USERPROFILE) { Join-Path $env:USERPROFILE 'OneDrive\\Desktop' }),
  (if ($env:APPDATA) { Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs' }),
  (if ($env:ProgramData) { Join-Path $env:ProgramData 'Microsoft\\Windows\\Start Menu\\Programs' }),
  (if ($env:APPDATA) { Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar' }),
  (if ($env:APPDATA) { Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch' })
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique

$items = @()
$seen = @{}
foreach ($r in $candidates) {
  Get-ChildItem -Path $r -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
    $fullLower = $_.FullName.ToLowerInvariant()
    if ($seen.ContainsKey($fullLower)) { return }
    try {
      $sc = $wsh.CreateShortcut($_.FullName)
      if ($sc.TargetPath) {
        $leaf = [System.IO.Path]::GetFileName($sc.TargetPath)
        if ($leaf -ieq $targetExe) {
          $seen[$fullLower] = $true
          $items += [PSCustomObject]@{
            path = $_.FullName
            target = $sc.TargetPath
            icon = $sc.IconLocation
          }
        }
      }
    } catch {}
  }
}
$json = if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($items) -Compress }
Write-Output '${JSON_START_MARKER}'
Write-Output $json
Write-Output '${JSON_END_MARKER}'
`;

  const raw = runPs(psScript, { VSC_TARGET_EXE_NAME: exeName });
  const parsed = extractMarkedJson<ShortcutEntry | ShortcutEntry[]>(raw);
  if (!parsed) {
    return [];
  }
  return Array.isArray(parsed) ? parsed : [parsed];
}

interface ShortcutUpdateOutcome {
  changed: number;
  skippedReadOnly: number;
  changedPaths: string[];
}

function updateShortcutIcons(
  updates: Array<{ path: string; icon: string }>,
  opts?: WindowsEnvOptions
): ShortcutUpdateOutcome {
  if (updates.length === 0) {
    return { changed: 0, skippedReadOnly: 0, changedPaths: [] };
  }
  const runPs = opts?.runPowershell || defaultRunPowershell;
  const psScript = `
$updates = @($env:VSC_ICON_UPDATES | ConvertFrom-Json)
$wsh = New-Object -ComObject WScript.Shell
$changed = 0
$skippedReadOnly = 0
$changedPaths = @()
foreach ($u in $updates) {
  if (Test-Path -LiteralPath $u.path) {
    try {
      $sc = $wsh.CreateShortcut($u.path)
      if ($sc.IconLocation -ne $u.icon) {
        $sc.IconLocation = $u.icon
        $sc.Save()
        $changed++
        $changedPaths += $u.path
      }
    } catch {
      $skippedReadOnly++
    }
  }
}
$res = [PSCustomObject]@{
  changed = $changed
  skippedReadOnly = $skippedReadOnly
  changedPaths = @($changedPaths)
}
Write-Output '${JSON_START_MARKER}'
Write-Output (ConvertTo-Json -InputObject $res -Compress)
Write-Output '${JSON_END_MARKER}'
`;
  const raw = runPs(psScript, { VSC_ICON_UPDATES: JSON.stringify(updates) });
  const parsed = extractMarkedJson<Partial<ShortcutUpdateOutcome>>(raw);
  return {
    changed: typeof parsed?.changed === 'number' ? parsed.changed : 0,
    skippedReadOnly: typeof parsed?.skippedReadOnly === 'number' ? parsed.skippedReadOnly : 0,
    changedPaths: Array.isArray(parsed?.changedPaths) ? parsed.changedPaths : [],
  };
}

function refreshWindowsShell(
  vscodeDirs: string[],
  changedShortcutPaths: string[],
  opts?: WindowsEnvOptions
): void {
  if (opts?.skipShellRefresh) {
    return;
  }
  const env = opts?.env || process.env;
  const runPs = opts?.runPowershell || defaultRunPowershell;
  const now = new Date();
  for (const root of vscodeDirs) {
    for (const manifestName of ['Code.VisualElementsManifest.xml', 'Code - Insiders.VisualElementsManifest.xml']) {
      const manifest = path.join(root, manifestName);
      if (fs.existsSync(manifest)) {
        try {
          fs.utimesSync(manifest, now, now);
        } catch {
          // Ignore if read-only.
        }
      }
    }
  }

  try {
    runPs(
      `
$code = @"
using System;
using System.Runtime.InteropServices;
public class VscShellNotify {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@
Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue | Out-Null
if ($env:VSC_CHANGED_PATHS) {
  $paths = @($env:VSC_CHANGED_PATHS | ConvertFrom-Json)
  foreach ($p in $paths) {
    if ($p) {
      $ptr = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni($p)
      try {
        [VscShellNotify]::SHChangeNotify(0x00002000, 0x0005, $ptr, [IntPtr]::Zero)
      } finally {
        [System.Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
      }
    }
  }
}
[VscShellNotify]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
`,
      { VSC_CHANGED_PATHS: JSON.stringify(changedShortcutPaths) }
    );
  } catch {
    // Non-fatal if shell notification fails.
  }

  if (!opts?.runPowershell) {
    const ie4uinit = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'ie4uinit.exe');
    if (fs.existsSync(ie4uinit)) {
      try {
        execFileSync(ie4uinit, ['-show'], { windowsHide: true, timeout: 10_000 });
      } catch {
        // Non-fatal.
      }
    }
  }
}

export function applyWindowsChristmasIcon(
  storageDir: string,
  opts?: WindowsEnvOptions
): IconOperationSummary {
  const icoPath = path.join(storageDir, 'assets', 'vsc_christmas.ico');
  if (!fs.existsSync(icoPath)) {
    throw new Error(`Missing Christmas icon asset at ${icoPath}`);
  }

  const state = loadState(storageDir);
  const runtime = opts?.runtime || state.runtime;
  const shortcuts = discoverWindowsVscodeShortcuts({ ...opts, runtime });
  const targetIcon = `${icoPath},0`;
  const icoLower = icoPath.toLowerCase();

  const updates: Array<{ path: string; icon: string }> = [];
  for (const sc of shortcuts) {
    const key = sc.path.toLowerCase();
    const currentIcon = sc.icon || ',0';
    if (!(key in state.shortcuts) && !currentIcon.toLowerCase().includes(icoLower)) {
      state.shortcuts[key] = { path: sc.path, original_icon: currentIcon };
    }
    if (currentIcon.toLowerCase() !== targetIcon.toLowerCase()) {
      updates.push({ path: sc.path, icon: targetIcon });
    }
  }

  const shortcutOutcome = updateShortcutIcons(updates, opts);
  const vscodeDirs = findVscodeDirs(runtime, opts?.env);
  const win32Dirs = findWin32AssetDirs(vscodeDirs, runtime);

  const assetHashes: Record<string, string> = {};
  const assetSources: Record<string, string> = {};
  for (const [winName, localName] of Object.entries(WIN32_ASSET_MAP)) {
    const srcPath = path.join(storageDir, 'assets', localName);
    if (fs.existsSync(srcPath)) {
      assetSources[winName] = srcPath;
      assetHashes[winName] = sha256File(srcPath);
    }
  }

  let win32Changed = 0;
  for (const { versionId, win32Dir } of win32Dirs) {
    const backupDir = path.join(storageDir, '.backups', 'win32', versionId);
    fs.mkdirSync(backupDir, { recursive: true });
    for (const [winName, srcPath] of Object.entries(assetSources)) {
      const destFile = path.join(win32Dir, winName);
      const backupFile = path.join(backupDir, winName);
      if (fs.existsSync(destFile)) {
        const currentHash = sha256File(destFile);
        if (!fs.existsSync(backupFile) && currentHash !== assetHashes[winName]) {
          fs.copyFileSync(destFile, backupFile);
        }
        if (currentHash !== assetHashes[winName] && tryCopyFile(srcPath, destFile, storageDir)) {
          win32Changed++;
        }
      }
    }
  }

  // Swap out/media/code-icon.svg (VS Code top-left titlebar corner icon) when enabled.
  const enableTitlebar = opts?.titlebarIcon ?? state.titlebarIcon ?? true;
  const titlebarOutcome = enableTitlebar
    ? applyTitlebarIcon(storageDir, { runtime, extraVscodeRoots: vscodeDirs, platform: 'win32' })
    : revertTitlebarIcon(storageDir, { runtime, extraVscodeRoots: vscodeDirs, platform: 'win32' });

  if (shortcutOutcome.changed > 0 || win32Changed > 0 || !state.active) {
    refreshWindowsShell(vscodeDirs, shortcutOutcome.changedPaths, opts);
  }

  state.active = true;
  state.titlebarIcon = enableTitlebar;
  if (runtime) {
    state.runtime = { ...state.runtime, ...runtime };
  }
  state.last_sync = new Date().toISOString();
  saveState(storageDir, state);

  const summary: IconOperationSummary = {
    platform: 'win32',
    supported: true,
    shortcuts_found: shortcuts.length,
    shortcuts_changed: shortcutOutcome.changed,
    shortcuts_skipped_readonly: shortcutOutcome.skippedReadOnly,
    assets_changed: win32Changed,
    win32_changed: win32Changed,
    linux_desktop_changed: 0,
    titlebar_changed: titlebarOutcome.changed,
    titlebar_skipped_readonly: titlebarOutcome.skippedReadonly,
  };
  appendLog(storageDir, `apply-win32 ${JSON.stringify(summary)}`);
  return summary;
}

export function revertWindowsToDefault(
  storageDir: string,
  opts?: WindowsEnvOptions
): IconOperationSummary {
  const state = loadState(storageDir);
  const runtime = opts?.runtime || state.runtime;
  const shortcuts = discoverWindowsVscodeShortcuts({ ...opts, runtime });
  const marker = path.join(storageDir, 'assets', 'vsc_christmas.ico').toLowerCase();

  const updates: Array<{ path: string; icon: string }> = [];
  const seen = new Set<string>();

  for (const sc of shortcuts) {
    const key = sc.path.toLowerCase();
    seen.add(key);
    const saved = state.shortcuts[key];
    const original = saved ? saved.original_icon : ',0';
    const current = sc.icon || ',0';
    if (current.toLowerCase() !== original.toLowerCase() && (saved || current.toLowerCase().includes(marker))) {
      updates.push({ path: sc.path, icon: original });
    }
  }

  for (const [key, entry] of Object.entries(state.shortcuts)) {
    if (!seen.has(key) && fs.existsSync(entry.path)) {
      updates.push({ path: entry.path, icon: entry.original_icon });
    }
  }

  const shortcutOutcome = updateShortcutIcons(updates, opts);
  const vscodeDirs = findVscodeDirs(runtime, opts?.env);
  const win32Dirs = findWin32AssetDirs(vscodeDirs, runtime);

  let win32Restored = 0;
  for (const { versionId, win32Dir } of win32Dirs) {
    const backupDir = path.join(storageDir, '.backups', 'win32', versionId);
    if (!fs.existsSync(backupDir)) {
      continue;
    }
    for (const winName of Object.keys(WIN32_ASSET_MAP)) {
      const backupFile = path.join(backupDir, winName);
      const destFile = path.join(win32Dir, winName);
      if (fs.existsSync(backupFile)) {
        if (
          (!fs.existsSync(destFile) || sha256File(backupFile) !== sha256File(destFile)) &&
          tryCopyFile(backupFile, destFile, storageDir)
        ) {
          win32Restored++;
        }
      }
    }
  }

  const titlebarOutcome = revertTitlebarIcon(storageDir, { runtime, extraVscodeRoots: vscodeDirs, platform: 'win32' });

  if (shortcutOutcome.changed > 0 || win32Restored > 0 || state.active) {
    refreshWindowsShell(vscodeDirs, shortcutOutcome.changedPaths, opts);
  }

  state.active = false;
  state.last_sync = new Date().toISOString();
  saveState(storageDir, state);

  const summary: IconOperationSummary = {
    platform: 'win32',
    supported: true,
    shortcuts_found: shortcuts.length,
    shortcuts_changed: shortcutOutcome.changed,
    shortcuts_skipped_readonly: shortcutOutcome.skippedReadOnly,
    assets_changed: win32Restored,
    win32_changed: win32Restored,
    linux_desktop_changed: 0,
    titlebar_changed: titlebarOutcome.changed,
    titlebar_skipped_readonly: titlebarOutcome.skippedReadonly,
  };
  appendLog(storageDir, `revert-win32 ${JSON.stringify(summary)}`);
  return summary;
}

/**
 * Installs user-level background scheduling on Windows with ZERO admin privileges:
 * 1. At-logon via HKCU\Software\Microsoft\Windows\CurrentVersion\Run (works for all standard users).
 * 2. Daily at 00:05 via a per-user Scheduled Task without -AtLogOn (non-fatal if blocked by GPO).
 */
export function installWindowsSchedule(storageDir: string, opts?: WindowsEnvOptions): ScheduleResult {
  const env = opts?.env || process.env;
  const runPs = opts?.runPowershell || defaultRunPowershell;
  const resolvedStorage = path.resolve(storageDir);
  const vbsPath = path.join(resolvedStorage, 'runner', 'run-sync.vbs');
  const ps1Path = path.join(resolvedStorage, 'runner', 'run-sync.ps1');

  const wscriptPath = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
  const useWscript =
    (opts?.wscriptExists !== undefined ? opts.wscriptExists : fs.existsSync(wscriptPath)) &&
    fs.existsSync(vbsPath);

  if (!useWscript && !fs.existsSync(ps1Path)) {
    throw new Error(`Scheduled runner script missing in ${path.join(resolvedStorage, 'runner')}`);
  }

  const psExe = resolvePowershellExe(env);
  const execBin = useWscript ? wscriptPath : psExe;
  const execArgs = useWscript
    ? `"${vbsPath}"`
    : `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${ps1Path}"`;
  const runKeyCmd = `"${execBin}" ${execArgs}`;

  const psScript = `
$runKeyPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
if (-not (Test-Path $runKeyPath)) {
  New-Item -Path $runKeyPath -Force | Out-Null
}
Set-ItemProperty -Path $runKeyPath -Name $env:VSC_RUN_KEY_NAME -Value $env:VSC_RUN_KEY_CMD

$taskRegistered = $false
$taskWarning = ''
try {
  $action = New-ScheduledTaskAction -Execute $env:VSC_EXEC_BIN -Argument $env:VSC_EXEC_ARGS -WorkingDirectory $env:VSC_STORAGE_DIR
  $triggerDaily = New-ScheduledTaskTrigger -Daily -At 00:05
  $settings = New-ScheduledTaskSettingsSet \`
    -AllowStartIfOnBatteries \`
    -DontStopIfGoingOnBatteries \`
    -StartWhenAvailable \`
    -Hidden \`
    -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
  Register-ScheduledTask \`
    -TaskName $env:VSC_TASK_NAME \`
    -Action $action \`
    -Trigger $triggerDaily \`
    -Settings $settings \`
    -Description 'Switches VS Code icon to Christmas from day after Thanksgiving through Dec 25 and reverts to default afterward.' \`
    -Force | Out-Null
  $taskRegistered = $true
} catch {
  $taskWarning = $_.Exception.Message
}

$res = [PSCustomObject]@{
  taskRegistered = $taskRegistered
  taskWarning = $taskWarning
}
Write-Output '${JSON_START_MARKER}'
Write-Output (ConvertTo-Json -InputObject $res -Compress)
Write-Output '${JSON_END_MARKER}'
`;

  const raw = runPs(psScript, {
    VSC_RUN_KEY_NAME: WINDOWS_RUN_KEY_VALUE,
    VSC_RUN_KEY_CMD: runKeyCmd,
    VSC_EXEC_BIN: execBin,
    VSC_EXEC_ARGS: execArgs,
    VSC_STORAGE_DIR: resolvedStorage,
    VSC_TASK_NAME: TASK_NAME,
  });

  const parsed = extractMarkedJson<{ taskRegistered?: boolean; taskWarning?: string }>(raw);
  if (parsed?.taskRegistered) {
    return {
      status: 'REGISTERED',
      mechanism: useWscript ? 'hkcu-run+scheduled-task(vbs)' : 'hkcu-run+scheduled-task(ps1)',
    };
  }
  return {
    status: 'REGISTERED',
    mechanism: useWscript ? 'hkcu-run(vbs)' : 'hkcu-run(ps1)',
    warning: parsed?.taskWarning || 'Daily Scheduled Task could not be registered; logon sync remains active.',
  };
}

export function uninstallWindowsSchedule(opts?: WindowsEnvOptions): string {
  const runPs = opts?.runPowershell || defaultRunPowershell;
  const psScript = `
$removed = $false
$runKeyPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
if (Test-Path $runKeyPath) {
  $prop = Get-ItemProperty -Path $runKeyPath -Name $env:VSC_RUN_KEY_NAME -ErrorAction SilentlyContinue
  if ($null -ne $prop) {
    Remove-ItemProperty -Path $runKeyPath -Name $env:VSC_RUN_KEY_NAME -ErrorAction SilentlyContinue
    $removed = $true
  }
}
try {
  if (Get-ScheduledTask -TaskName $env:VSC_TASK_NAME -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $env:VSC_TASK_NAME -Confirm:$false -ErrorAction SilentlyContinue
    $removed = $true
  }
} catch {}
if ($removed) { Write-Output 'REMOVED' } else { Write-Output 'NOT_FOUND' }
`;
  const out = runPs(psScript, {
    VSC_RUN_KEY_NAME: WINDOWS_RUN_KEY_VALUE,
    VSC_TASK_NAME: TASK_NAME,
  });
  return out.includes('REMOVED') ? 'REMOVED' : 'NOT_FOUND';
}
