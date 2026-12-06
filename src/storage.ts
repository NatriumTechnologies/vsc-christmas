import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isSeasonalMode, PersistedState, RuntimeContext, VscodeEdition } from './types';

export const TASK_NAME = 'VSC Christmas Icon Sync';
export const EXTENSION_ID = 'natriumtechnologies.vsc-christmas';
export const STATE_VERSION = 2;

export const ASSET_FILES = [
  'vsc_christmas.ico',
  'vsc_christmas.png',
  'vsc_christmas.svg',
  'extension_icon.png',
  'code_150x150.png',
  'code_70x70.png',
] as const;

export const RUNNER_FILES = [
  'types.js',
  'dateWindow.js',
  'storage.js',
  'titlebarIcon.js',
  'windowsIconManager.js',
  'linuxIconManager.js',
  'iconManager.js',
  'cli.js',
] as const;

export function detectVscodeEdition(runtime?: RuntimeContext): VscodeEdition {
  if (runtime?.edition === 'insiders' || runtime?.edition === 'stable') {
    return runtime.edition;
  }
  const haystack = [runtime?.appName, runtime?.appRoot, runtime?.execPath]
    .filter((v): v is string => Boolean(v))
    .join(' ')
    .toLowerCase();
  return haystack.includes('insiders') ? 'insiders' : 'stable';
}

export function defaultExtensionsDir(
  edition: VscodeEdition = 'stable',
  homeDir: string = os.homedir()
): string {
  const folder = edition === 'insiders' ? '.vscode-insiders' : '.vscode';
  return path.join(homeDir, folder, 'extensions');
}

export function defaultStorageDir(
  platform: NodeJS.Platform = process.platform,
  edition: VscodeEdition = 'stable',
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): string {
  const codeFolder = edition === 'insiders' ? 'Code - Insiders' : 'Code';
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, codeFolder, 'User', 'globalStorage', EXTENSION_ID);
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', codeFolder, 'User', 'globalStorage', EXTENSION_ID);
  }
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, codeFolder, 'User', 'globalStorage', EXTENSION_ID);
}

/**
 * Checks whether at least one non-obsolete version folder for VSC Christmas exists
 * in the extensions directory. Using `.obsolete` + directory presence works across
 * default profiles, custom VS Code Profiles, Insiders, and fresh installs without
 * false negatives from root `extensions.json`.
 */
export function isExtensionInstalled(extensionsDir: string = defaultExtensionsDir()): boolean {
  if (!fs.existsSync(extensionsDir)) {
    return false;
  }

  const obsoleteKeys = new Set<string>();
  const obsoletePath = path.join(extensionsDir, '.obsolete');
  if (fs.existsSync(obsoletePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(obsoletePath, 'utf8')) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed)) {
        if (v) {
          obsoleteKeys.add(k.toLowerCase());
        }
      }
    } catch {
      // Transient partial write by VS Code; fail open so we never falsely revert.
      return true;
    }
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(extensionsDir, { withFileTypes: true });
  } catch {
    return true;
  }

  const activeDirs = entries.filter(
    (entry) =>
      entry.isDirectory() &&
      entry.name.toLowerCase().startsWith(`${EXTENSION_ID}-`) &&
      !obsoleteKeys.has(entry.name.toLowerCase())
  );

  return activeDirs.length > 0;
}

export function appendLog(storageDir: string, message: string): void {
  try {
    fs.mkdirSync(storageDir, { recursive: true });
    const logPath = path.join(storageDir, 'vsc-christmas.log');
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 256 * 1024) {
      const prev = path.join(storageDir, 'vsc-christmas.log.1');
      if (fs.existsSync(prev)) {
        fs.unlinkSync(prev);
      }
      fs.renameSync(logPath, prev);
    }
    const line = `${new Date().toISOString()} ${message}\n`;
    fs.appendFileSync(logPath, line, 'utf8');
  } catch {
    // Logging must never block icon sync.
  }
}

export function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export function writeTextIfChangedAtomic(targetPath: string, content: string, mode?: number): boolean {
  if (fs.existsSync(targetPath)) {
    try {
      if (fs.readFileSync(targetPath, 'utf8') === content) {
        if (mode !== undefined) {
          try {
            fs.chmodSync(targetPath, mode);
          } catch {
            // Ignore chmod errors on Windows/NTFS.
          }
        }
        return false;
      }
    } catch {
      // Fall through to atomic rewrite.
    }
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    if (mode !== undefined) {
      try {
        fs.chmodSync(tmpPath, mode);
      } catch {
        // Ignore chmod errors on Windows/NTFS.
      }
    }
    fs.renameSync(tmpPath, targetPath);
    return true;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore cleanup errors.
    }
    const code = (err as NodeJS.ErrnoException)?.code;
    if ((code === 'EBUSY' || code === 'EPERM') && fs.existsSync(targetPath)) {
      return false;
    }
    throw err;
  }
}

export function tryCopyFile(src: string, dst: string, storageDir: string): boolean {
  try {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      appendLog(storageDir, `skipped protected path (${code}): ${dst}`);
      return false;
    }
    throw err;
  }
}

export function createEmptyState(): PersistedState {
  return {
    version: STATE_VERSION,
    active: false,
    configMode: 'auto',
    titlebarIcon: true,
    shortcuts: {},
    linuxDesktopEntries: {},
    linuxInstalledIcons: [],
    last_sync: null,
  };
}

export function loadState(storageDir: string): PersistedState {
  const statePath = path.join(storageDir, '.backups', 'state.json');
  if (!fs.existsSync(statePath)) {
    return createEmptyState();
  }
  try {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<PersistedState>;
    return {
      version: typeof raw.version === 'number' ? raw.version : STATE_VERSION,
      active: Boolean(raw.active),
      configMode: isSeasonalMode(raw.configMode) ? raw.configMode : 'auto',
      titlebarIcon: typeof raw.titlebarIcon === 'boolean' ? raw.titlebarIcon : true,
      runtime: raw.runtime && typeof raw.runtime === 'object' ? raw.runtime : undefined,
      shortcuts: raw.shortcuts && typeof raw.shortcuts === 'object' ? raw.shortcuts : {},
      linuxDesktopEntries:
        raw.linuxDesktopEntries && typeof raw.linuxDesktopEntries === 'object' ? raw.linuxDesktopEntries : {},
      linuxInstalledIcons: Array.isArray(raw.linuxInstalledIcons) ? raw.linuxInstalledIcons : [],
      last_sync: typeof raw.last_sync === 'string' ? raw.last_sync : null,
    };
  } catch (err) {
    appendLog(storageDir, `corrupted state.json reset: ${String(err)}`);
    return createEmptyState();
  }
}

export function saveState(storageDir: string, state: PersistedState): void {
  const backupsDir = path.join(storageDir, '.backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const statePath = path.join(backupsDir, 'state.json');
  const content = JSON.stringify({ ...state, version: STATE_VERSION }, null, 2);
  writeTextIfChangedAtomic(statePath, content);
}

export function posixShellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function powershellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function vbscriptEscape(value: string): string {
  return value.replace(/"/g, '""');
}

export function findLinuxCodeExecutable(runtime?: RuntimeContext): string {
  const edition = detectVscodeEdition(runtime);
  const candidates: string[] = [];
  if (runtime?.execPath) {
    candidates.push(runtime.execPath);
  }
  if (runtime?.appRoot) {
    const binName = edition === 'insiders' ? 'code-insiders' : 'code';
    candidates.push(path.resolve(runtime.appRoot, '..', '..', binName));
  }
  if (edition === 'insiders') {
    candidates.push(
      '/usr/share/code-insiders/code-insiders',
      '/opt/visual-studio-code-insiders/code-insiders',
      '/snap/code-insiders/current/usr/share/code-insiders/code-insiders',
      '/usr/bin/code-insiders'
    );
  } else {
    candidates.push(
      '/usr/share/code/code',
      '/opt/visual-studio-code/code',
      '/snap/code/current/usr/share/code/code',
      '/usr/lib/code/code',
      '/usr/bin/code'
    );
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return runtime?.execPath || (edition === 'insiders' ? '/usr/share/code-insiders/code-insiders' : '/usr/share/code/code');
}

export function findWindowsCodeExecutable(runtime?: RuntimeContext, env: NodeJS.ProcessEnv = process.env): string {
  const edition = detectVscodeEdition(runtime);
  const exeName = edition === 'insiders' ? 'Code - Insiders.exe' : 'Code.exe';
  const dirName = edition === 'insiders' ? 'Microsoft VS Code Insiders' : 'Microsoft VS Code';

  const candidates: string[] = [];
  if (runtime?.execPath) {
    candidates.push(runtime.execPath);
  }
  if (runtime?.appRoot) {
    candidates.push(
      path.resolve(runtime.appRoot, '..', '..', exeName),
      path.resolve(runtime.appRoot, '..', '..', '..', exeName)
    );
  }
  candidates.push(
    path.join(env.LOCALAPPDATA || '', 'Programs', dirName, exeName),
    path.join(env.ProgramFiles || '', dirName, exeName),
    path.join(env['ProgramFiles(x86)'] || '', dirName, exeName)
  );

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return runtime?.execPath || path.join(env.LOCALAPPDATA || '', 'Programs', dirName, exeName);
}

export function ensureStorageSeeded(
  extensionDir: string,
  storageDir: string,
  runtime?: RuntimeContext,
  platform: NodeJS.Platform = process.platform
): void {
  const resolvedStorage = path.resolve(storageDir);
  const assetsDest = path.join(resolvedStorage, 'assets');
  const runnerDest = path.join(resolvedStorage, 'runner');
  fs.mkdirSync(assetsDest, { recursive: true });
  fs.mkdirSync(runnerDest, { recursive: true });

  const assetsSrc = path.join(extensionDir, 'assets');
  for (const name of ASSET_FILES) {
    const src = path.join(assetsSrc, name);
    const dst = path.join(assetsDest, name);
    if (fs.existsSync(src) && (!fs.existsSync(dst) || sha256File(src) !== sha256File(dst))) {
      fs.copyFileSync(src, dst);
    }
  }

  const outSrc = path.join(extensionDir, 'out');
  for (const jsName of RUNNER_FILES) {
    const src = path.join(outSrc, jsName);
    const dst = path.join(runnerDest, jsName);
    if (fs.existsSync(src) && (!fs.existsSync(dst) || sha256File(src) !== sha256File(dst))) {
      fs.copyFileSync(src, dst);
    }
  }

  const resolvedExtDir = path.resolve(extensionDir);
  const parentExtRoot = path.dirname(resolvedExtDir);
  const isInstalledInExtensionsRoot = path
    .basename(resolvedExtDir)
    .toLowerCase()
    .startsWith(`${EXTENSION_ID}-`);

  const cliJs = path.join(runnerDest, 'cli.js');

  if (platform === 'win32') {
    const codeExe = findWindowsCodeExecutable(runtime);
    const extDirVbsArg = isInstalledInExtensionsRoot
      ? ` --extensions-dir ""${vbscriptEscape(parentExtRoot)}""`
      : '';
    const vbsPath = path.join(runnerDest, 'run-sync.vbs');
    const vbsContent = [
      'Set sh = CreateObject("WScript.Shell")',
      'Set env = sh.Environment("PROCESS")',
      'env("ELECTRON_RUN_AS_NODE") = "1"',
      `cmd = """${vbscriptEscape(codeExe)}"" ""${vbscriptEscape(cliJs)}"" sync --storage ""${vbscriptEscape(resolvedStorage)}""${extDirVbsArg}"`,
      'rc = sh.Run(cmd, 0, True)',
      'WScript.Quit rc',
      '',
    ].join('\r\n');
    writeTextIfChangedAtomic(vbsPath, vbsContent);

    const psArgs = [
      powershellSingleQuote(cliJs),
      "'sync'",
      "'--storage'",
      powershellSingleQuote(resolvedStorage),
    ];
    if (isInstalledInExtensionsRoot) {
      psArgs.push("'--extensions-dir'", powershellSingleQuote(parentExtRoot));
    }
    const psPath = path.join(runnerDest, 'run-sync.ps1');
    const psContent = [
      "$ErrorActionPreference = 'Stop'",
      "$env:ELECTRON_RUN_AS_NODE = '1'",
      `& ${powershellSingleQuote(codeExe)} ${psArgs.join(' ')}`,
      'exit $LASTEXITCODE',
      '',
    ].join('\r\n');
    writeTextIfChangedAtomic(psPath, psContent);
  } else if (platform === 'linux') {
    const codeBin = findLinuxCodeExecutable(runtime);
    const shArgs = [
      posixShellQuote(cliJs),
      'sync',
      '--storage',
      posixShellQuote(resolvedStorage),
    ];
    if (isInstalledInExtensionsRoot) {
      shArgs.push('--extensions-dir', posixShellQuote(parentExtRoot));
    }
    const shPath = path.join(runnerDest, 'run-sync.sh');
    const shContent = [
      '#!/usr/bin/env sh',
      'set -eu',
      'export ELECTRON_RUN_AS_NODE=1',
      `exec ${posixShellQuote(codeBin)} ${shArgs.join(' ')}`,
      '',
    ].join('\n');
    writeTextIfChangedAtomic(shPath, shContent, 0o755);
  }

  if (runtime) {
    const state = loadState(resolvedStorage);
    const mergedRuntime: RuntimeContext = {
      ...state.runtime,
      ...runtime,
      edition: detectVscodeEdition({ ...state.runtime, ...runtime }),
    };
    const changed = JSON.stringify(state.runtime) !== JSON.stringify(mergedRuntime);
    if (changed) {
      state.runtime = mergedRuntime;
      saveState(resolvedStorage, state);
    }
  }
}
