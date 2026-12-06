import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import {
  appendLog,
  detectVscodeEdition,
  loadState,
  posixShellQuote,
  saveState,
  sha256File,
  tryCopyFile,
  writeTextIfChangedAtomic,
} from './storage';
import { applyTitlebarIcon, revertTitlebarIcon } from './titlebarIcon';
import {
  IconOperationSummary,
  LinuxDesktopTarget,
  RuntimeContext,
  ScheduleResult,
  VscodeEdition,
} from './types';

export const LINUX_MANAGED_MARKER = '# Managed by VSC Christmas';
export const LINUX_ICON_NAME = 'vsc-christmas';
export const LINUX_SYSTEMD_UNIT = 'vsc-christmas';
export const LINUX_CRON_MARKER = '# vsc-christmas-icon-sync';

const STABLE_DESKTOP_IDS = new Set([
  'code.desktop',
  'code-url-handler.desktop',
  'com.microsoft.vscode.desktop',
  'com.microsoft.vscode.urlhandler.desktop',
  'visual-studio-code.desktop',
  'visual-studio-code-url-handler.desktop',
  'code_code.desktop',
  'code_code-url-handler.desktop',
  'com.visualstudio.code.desktop',
]);

const INSIDERS_DESKTOP_IDS = new Set([
  'code-insiders.desktop',
  'code-insiders-url-handler.desktop',
  'com.microsoft.vscodeinsiders.desktop',
  'com.microsoft.vscodeinsiders.urlhandler.desktop',
  'visual-studio-code-insiders.desktop',
  'visual-studio-code-insiders-url-handler.desktop',
  'code-insiders_code-insiders.desktop',
  'com.visualstudio.code.insiders.desktop',
]);

export interface CommandRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (cmd: string, args: string[], input?: string) => CommandRunResult;

export interface LinuxEnvOptions {
  homeDir?: string;
  xdgDataHome?: string;
  xdgDataDirs?: string[];
  xdgConfigHome?: string;
  desktopDir?: string;
  runtime?: RuntimeContext;
  titlebarIcon?: boolean;
  skipCacheRefresh?: boolean;
  runCommand?: CommandRunner;
}

export interface ParsedDesktopFile {
  sections: Record<string, Record<string, string>>;
  iconsBySection: Record<string, string>;
  managed: boolean;
}

export interface DiscoveredLinuxDesktop {
  desktopId: string;
  sourcePath: string;
  destPath: string;
  isUserDesktopShortcut: boolean;
  currentIcons: Record<string, string>;
  alreadyManaged: boolean;
}

function defaultRunCommand(cmd: string, args: string[], input?: string): CommandRunResult {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 15_000,
    });
    return { ok: true, stdout: stdout ?? '', stderr: '' };
  } catch (err) {
    const e = err as { stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
    return {
      ok: false,
      stdout: e.stdout ? String(e.stdout) : '',
      stderr: e.stderr ? String(e.stderr) : e.message || String(err),
    };
  }
}

export function resolveLinuxEnv(opts?: LinuxEnvOptions): {
  homeDir: string;
  xdgDataHome: string;
  xdgDataDirs: string[];
  xdgConfigHome: string;
  desktopDir: string;
  runCommand: CommandRunner;
} {
  const homeDir = opts?.homeDir || os.homedir();
  const xdgDataHome = opts?.xdgDataHome || process.env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share');
  const xdgConfigHome = opts?.xdgConfigHome || process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config');

  let xdgDataDirs: string[];
  if (opts?.xdgDataDirs) {
    xdgDataDirs = opts.xdgDataDirs;
  } else {
    const raw = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share')
      .split(':')
      .map((s) => s.trim())
      .filter(Boolean);
    const defaults = [
      '/usr/local/share',
      '/usr/share',
      '/var/lib/snapd/desktop',
      '/var/lib/flatpak/exports/share',
      path.join(xdgDataHome, 'flatpak', 'exports', 'share'),
    ];
    xdgDataDirs = Array.from(new Set([...raw, ...defaults]));
  }

  const desktopDir = opts?.desktopDir || resolveXdgDesktopDir(homeDir, xdgConfigHome);
  return {
    homeDir,
    xdgDataHome,
    xdgDataDirs,
    xdgConfigHome,
    desktopDir,
    runCommand: opts?.runCommand || defaultRunCommand,
  };
}

export function resolveXdgDesktopDir(homeDir: string, xdgConfigHome: string): string {
  const userDirsPath = path.join(xdgConfigHome, 'user-dirs.dirs');
  if (fs.existsSync(userDirsPath)) {
    try {
      const text = fs.readFileSync(userDirsPath, 'utf8');
      const match = /^XDG_DESKTOP_DIR=(?:"([^"]+)"|'([^']+)'|(\S+))/m.exec(text);
      const raw = match?.[1] || match?.[2] || match?.[3];
      if (raw) {
        return raw.replace(/^\$HOME(?=\/|$)/, homeDir);
      }
    } catch {
      // Fall back to ~/Desktop.
    }
  }
  return path.join(homeDir, 'Desktop');
}

export function parseDesktopFile(content: string): ParsedDesktopFile {
  const sections: Record<string, Record<string, string>> = {};
  const iconsBySection: Record<string, string> = {};
  let currentSection = '';
  let managed = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed === LINUX_MANAGED_MARKER) {
      managed = true;
      continue;
    }
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const sectionMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      if (!sections[currentSection]) {
        sections[currentSection] = {};
      }
      continue;
    }
    const eqIdx = rawLine.indexOf('=');
    if (eqIdx > 0 && currentSection) {
      const key = rawLine.slice(0, eqIdx).trim();
      const value = rawLine.slice(eqIdx + 1).trim();
      sections[currentSection][key] = value;
      if (key === 'Icon') {
        iconsBySection[currentSection] = value;
      }
    }
  }

  return { sections, iconsBySection, managed };
}

export function rewriteDesktopIcons(
  content: string,
  iconTarget: string | Record<string, string>,
  options: { addManagedMarker?: boolean; stripManagedMarker?: boolean } = {}
): string {
  const lines = content.split(/\r?\n/);
  const out: string[] = [];
  let currentSection = '';
  let sawIconInDesktopEntry = false;
  let desktopEntryInsertIdx = -1;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === LINUX_MANAGED_MARKER) {
      if (!options.stripManagedMarker && options.addManagedMarker) {
        // Re-added cleanly at the top below.
      }
      continue;
    }

    const sectionMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (sectionMatch) {
      if (currentSection === 'Desktop Entry' && !sawIconInDesktopEntry && typeof iconTarget === 'string') {
        out.push(`Icon=${iconTarget}`);
        sawIconInDesktopEntry = true;
      }
      currentSection = sectionMatch[1].trim();
      out.push(line);
      if (currentSection === 'Desktop Entry') {
        desktopEntryInsertIdx = out.length;
      }
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx > 0 && currentSection && line.slice(0, eqIdx).trim() === 'Icon') {
      const nextIcon =
        typeof iconTarget === 'string'
          ? iconTarget
          : iconTarget[currentSection] ?? iconTarget['Desktop Entry'];
      if (currentSection === 'Desktop Entry') {
        sawIconInDesktopEntry = true;
      }
      if (nextIcon !== undefined) {
        out.push(`Icon=${nextIcon}`);
        continue;
      }
    }

    out.push(line);
  }

  if (currentSection === 'Desktop Entry' && !sawIconInDesktopEntry && typeof iconTarget === 'string') {
    out.push(`Icon=${iconTarget}`);
    sawIconInDesktopEntry = true;
  } else if (!sawIconInDesktopEntry && desktopEntryInsertIdx >= 0 && typeof iconTarget === 'string') {
    out.splice(desktopEntryInsertIdx, 0, `Icon=${iconTarget}`);
  }

  if (options.addManagedMarker && !options.stripManagedMarker) {
    out.unshift(LINUX_MANAGED_MARKER);
  }

  let result = out.join('\n');
  if (!result.endsWith('\n')) {
    result += '\n';
  }
  return result;
}

export function isVscodeDesktopEntry(
  filePath: string,
  parsed: ParsedDesktopFile,
  edition: VscodeEdition = 'stable'
): boolean {
  const baseName = path.basename(filePath).toLowerCase();
  const knownSet = edition === 'insiders' ? INSIDERS_DESKTOP_IDS : STABLE_DESKTOP_IDS;
  if (knownSet.has(baseName)) {
    return true;
  }

  const entry = parsed.sections['Desktop Entry'];
  if (!entry || entry['Type'] !== 'Application') {
    return false;
  }

  const wmClass = (entry['StartupWMClass'] || '').trim().toLowerCase();
  const execVal = (entry['Exec'] || '').trim().toLowerCase();
  const nameVal = (entry['Name'] || '').trim().toLowerCase();

  if (edition === 'insiders') {
    if (
      wmClass === 'code - insiders' ||
      wmClass === 'code-insiders' ||
      wmClass === 'com.microsoft.vscodeinsiders'
    ) {
      return true;
    }
    return (
      nameVal.includes('visual studio code') &&
      nameVal.includes('insiders') &&
      /(?:^|[\s/"'])code-insiders(?:$|[\s"'])/.test(execVal)
    );
  }

  // Exclude Insiders and forks when targeting stable VS Code.
  if (
    nameVal.includes('insiders') ||
    nameVal.includes('codium') ||
    nameVal.includes('cursor') ||
    nameVal.includes('windsurf') ||
    nameVal.includes('antigravity')
  ) {
    return false;
  }

  if (wmClass === 'code' || wmClass === 'com.microsoft.vscode' || wmClass === 'visual-studio-code') {
    return true;
  }

  const execMatchesCode =
    /(?:^|\/)code(?:\s|$|")/.test(execVal) ||
    execVal.includes('flatpak run') && execVal.includes('com.visualstudio.code');
  return execMatchesCode && nameVal.includes('visual studio code');
}

export function discoverLinuxDesktopTargets(opts?: LinuxEnvOptions): DiscoveredLinuxDesktop[] {
  const env = resolveLinuxEnv(opts);
  const edition = detectVscodeEdition(opts?.runtime);
  const userAppsDir = path.join(env.xdgDataHome, 'applications');

  const systemCandidates = new Map<string, { filePath: string; parsed: ParsedDesktopFile }>();
  for (const dataDir of env.xdgDataDirs) {
    const appsDir = path.join(dataDir, 'applications');
    if (path.resolve(appsDir) === path.resolve(userAppsDir) || !fs.existsSync(appsDir)) {
      continue;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(appsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.name.endsWith('.desktop') || (!entry.isFile() && !entry.isSymbolicLink())) {
        continue;
      }
      const key = entry.name.toLowerCase();
      if (systemCandidates.has(key)) {
        continue; // First XDG_DATA_DIRS hit wins per Freedesktop spec.
      }
      const fullPath = path.join(appsDir, entry.name);
      try {
        const parsed = parseDesktopFile(fs.readFileSync(fullPath, 'utf8'));
        if (isVscodeDesktopEntry(fullPath, parsed, edition)) {
          systemCandidates.set(key, { filePath: fullPath, parsed });
        }
      } catch {
        // Skip unreadable entries.
      }
    }
  }

  const userCandidates = new Map<string, { filePath: string; parsed: ParsedDesktopFile }>();
  if (fs.existsSync(userAppsDir)) {
    try {
      for (const entry of fs.readdirSync(userAppsDir, { withFileTypes: true })) {
        if (!entry.name.endsWith('.desktop') || (!entry.isFile() && !entry.isSymbolicLink())) {
          continue;
        }
        const fullPath = path.join(userAppsDir, entry.name);
        try {
          const parsed = parseDesktopFile(fs.readFileSync(fullPath, 'utf8'));
          if (isVscodeDesktopEntry(fullPath, parsed, edition)) {
            userCandidates.set(entry.name.toLowerCase(), { filePath: fullPath, parsed });
          }
        } catch {
          // Skip unreadable entries.
        }
      }
    } catch {
      // Ignore unreadable user applications dir.
    }
  }

  const results: DiscoveredLinuxDesktop[] = [];
  const allAppKeys = new Set([...systemCandidates.keys(), ...userCandidates.keys()]);
  for (const key of allAppKeys) {
    const sys = systemCandidates.get(key);
    const usr = userCandidates.get(key);
    const desktopId = path.basename(usr?.filePath || sys!.filePath);
    const destPath = path.join(userAppsDir, desktopId);

    if (usr && !usr.parsed.managed) {
      // User already maintains a custom .desktop entry; modify in place.
      results.push({
        desktopId,
        sourcePath: usr.filePath,
        destPath,
        isUserDesktopShortcut: false,
        currentIcons: usr.parsed.iconsBySection,
        alreadyManaged: false,
      });
    } else if (sys) {
      // Either no user override yet, or an existing VSC Christmas override -> read fresh from system entry.
      results.push({
        desktopId,
        sourcePath: sys.filePath,
        destPath,
        isUserDesktopShortcut: false,
        currentIcons: usr ? usr.parsed.iconsBySection : sys.parsed.iconsBySection,
        alreadyManaged: Boolean(usr?.parsed.managed),
      });
    } else if (usr) {
      results.push({
        desktopId,
        sourcePath: usr.filePath,
        destPath,
        isUserDesktopShortcut: false,
        currentIcons: usr.parsed.iconsBySection,
        alreadyManaged: usr.parsed.managed,
      });
    }
  }

  // Also discover user Desktop shortcuts (e.g. ~/Desktop/code.desktop).
  if (env.desktopDir && fs.existsSync(env.desktopDir)) {
    try {
      for (const entry of fs.readdirSync(env.desktopDir, { withFileTypes: true })) {
        if (!entry.name.endsWith('.desktop') || (!entry.isFile() && !entry.isSymbolicLink())) {
          continue;
        }
        const fullPath = path.join(env.desktopDir, entry.name);
        try {
          const parsed = parseDesktopFile(fs.readFileSync(fullPath, 'utf8'));
          if (isVscodeDesktopEntry(fullPath, parsed, edition)) {
            results.push({
              desktopId: entry.name,
              sourcePath: fullPath,
              destPath: fullPath,
              isUserDesktopShortcut: true,
              currentIcons: parsed.iconsBySection,
              alreadyManaged: parsed.managed,
            });
          }
        } catch {
          // Skip unreadable entries.
        }
      }
    } catch {
      // Ignore unreadable Desktop dir.
    }
  }

  return results;
}

function findWritableLinuxCodePngPaths(runtime?: RuntimeContext): string[] {
  const candidates: string[] = [];
  if (runtime?.appRoot) {
    candidates.push(path.join(runtime.appRoot, 'resources', 'linux', 'code.png'));
  }
  if (runtime?.execPath) {
    candidates.push(path.join(path.dirname(runtime.execPath), 'resources', 'app', 'resources', 'linux', 'code.png'));
  }

  const found: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const resolved = path.resolve(candidate);
    if (!seen.has(resolved) && fs.existsSync(resolved)) {
      seen.add(resolved);
      found.push(resolved);
    }
  }
  return found;
}

export function refreshLinuxDesktop(opts?: LinuxEnvOptions): void {
  if (opts?.skipCacheRefresh) {
    return;
  }
  const env = resolveLinuxEnv(opts);
  const userAppsDir = path.join(env.xdgDataHome, 'applications');
  const hicolorDir = path.join(env.xdgDataHome, 'icons', 'hicolor');

  // Touching the applications directory nudges GLib/GNOME and KDE KDirWatch immediately.
  if (fs.existsSync(userAppsDir)) {
    try {
      const now = new Date();
      fs.utimesSync(userAppsDir, now, now);
    } catch {
      // Non-fatal.
    }
    env.runCommand('update-desktop-database', [userAppsDir]);
  }

  if (fs.existsSync(hicolorDir)) {
    env.runCommand('gtk-update-icon-cache', ['-f', '-t', hicolorDir]);
  }

  // Clear stale KDE Plasma disk icon cache if present.
  const kcachePath = path.join(env.homeDir, '.cache', 'icon-cache.kcache');
  if (fs.existsSync(kcachePath)) {
    try {
      fs.unlinkSync(kcachePath);
    } catch {
      // Non-fatal.
    }
  }

  // KDE Plasma 6 / Plasma 5 desktop service cache refresh.
  const k6 = env.runCommand('kbuildsycoca6', ['--noincremental']);
  if (!k6.ok) {
    env.runCommand('kbuildsycoca5', ['--noincremental']);
  }

  // Broadcast KDE KIconLoader iconChanged D-Bus signal so plasmashell/kwin flush cached icons.
  // Groups: 0=Desktop, 1=Toolbar, 3=Small, 4=Panel.
  for (const group of ['0', '1', '3', '4']) {
    const emitted = env.runCommand('gdbus', [
      'emit',
      '--session',
      '--object-path',
      '/KIconLoader',
      '--signal',
      'org.kde.KIconLoader.iconChanged',
      group,
    ]);
    if (!emitted.ok) {
      env.runCommand('dbus-send', [
        '--session',
        '--type=signal',
        '/KIconLoader',
        'org.kde.KIconLoader.iconChanged',
        `int32:${group}`,
      ]);
    }
  }
}

export function applyLinuxChristmasIcon(
  storageDir: string,
  opts?: LinuxEnvOptions
): IconOperationSummary {
  const env = resolveLinuxEnv(opts);
  const png512Src = path.join(storageDir, 'assets', 'vsc_christmas.png');
  const png128Src = path.join(storageDir, 'assets', 'extension_icon.png');
  if (!fs.existsSync(png512Src)) {
    throw new Error(`Missing Christmas PNG icon asset at ${png512Src}`);
  }

  const state = loadState(storageDir);
  const runtime = opts?.runtime || state.runtime;

  // Install into XDG hicolor so all launchers/docks/DEs have clean access (including Snap/Flatpak hosts).
  const icon512Dest = path.join(env.xdgDataHome, 'icons', 'hicolor', '512x512', 'apps', `${LINUX_ICON_NAME}.png`);
  const icon128Dest = path.join(env.xdgDataHome, 'icons', 'hicolor', '128x128', 'apps', `${LINUX_ICON_NAME}.png`);
  const installedIcons: string[] = [];
  let assetsChanged = 0;

  for (const [src, dst] of [
    [png512Src, icon512Dest],
    [fs.existsSync(png128Src) ? png128Src : png512Src, icon128Dest],
  ] as const) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (!fs.existsSync(dst) || sha256File(src) !== sha256File(dst)) {
      fs.copyFileSync(src, dst);
      assetsChanged++;
    }
    installedIcons.push(dst);
  }
  state.linuxInstalledIcons = Array.from(new Set([...state.linuxInstalledIcons, ...installedIcons]));

  // Discover and update VS Code .desktop files using the absolute path to icon512Dest.
  const targets = discoverLinuxDesktopTargets({ ...opts, runtime });
  let desktopChanged = 0;
  let skippedReadonly = 0;

  for (const target of targets) {
    const existingRecord = state.linuxDesktopEntries[target.destPath];
    const isUnmanagedUserFile = fs.existsSync(target.destPath) && !target.alreadyManaged;
    const isNewOverride =
      !target.isUserDesktopShortcut &&
      !isUnmanagedUserFile &&
      path.resolve(target.sourcePath) !== path.resolve(target.destPath);

    const createdOverride = isUnmanagedUserFile
      ? false
      : existingRecord
        ? existingRecord.createdOverride
        : isNewOverride;

    let originalIcons = existingRecord?.originalIcons;
    if (!originalIcons || Object.keys(originalIcons).length === 0) {
      const sourceParsed = parseDesktopFile(fs.readFileSync(target.sourcePath, 'utf8'));
      originalIcons = { ...sourceParsed.iconsBySection };
    }

    // Back up pre-existing user-owned .desktop files once before modifying.
    if (!createdOverride && fs.existsSync(target.destPath)) {
      const hashId = crypto.createHash('sha256').update(target.destPath).digest('hex').slice(0, 16);
      const backupFile = path.join(storageDir, '.backups', 'linux', `${hashId}.desktop`);
      if (!fs.existsSync(backupFile)) {
        fs.mkdirSync(path.dirname(backupFile), { recursive: true });
        fs.copyFileSync(target.destPath, backupFile);
      }
    }

    const sourceContent = fs.readFileSync(target.sourcePath, 'utf8');
    const updatedContent = rewriteDesktopIcons(sourceContent, icon512Dest, {
      addManagedMarker: createdOverride,
      stripManagedMarker: !createdOverride,
    });

    let existingMode: number | undefined;
    if (fs.existsSync(target.destPath)) {
      try {
        existingMode = fs.statSync(target.destPath).mode & 0o777;
      } catch {
        existingMode = undefined;
      }
    } else if (target.isUserDesktopShortcut) {
      existingMode = 0o755;
    } else {
      existingMode = 0o644;
    }

    try {
      const changed = writeTextIfChangedAtomic(target.destPath, updatedContent, existingMode);
      if (changed) {
        desktopChanged++;
      }
      const record: LinuxDesktopTarget = {
        path: target.destPath,
        sourcePath: target.sourcePath,
        createdOverride,
        desktopId: target.desktopId,
        originalIcons,
      };
      state.linuxDesktopEntries[target.destPath] = record;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
        skippedReadonly++;
        appendLog(storageDir, `skipped protected desktop file (${code}): ${target.destPath}`);
      } else {
        throw err;
      }
    }
  }

  // Swap user-writable resources/linux/code.png when available (e.g. tarball/user installs).
  const codePngPaths = findWritableLinuxCodePngPaths(runtime);
  const christmasHash = sha256File(png512Src);
  for (const codePng of codePngPaths) {
    const hashId = crypto.createHash('sha256').update(codePng).digest('hex').slice(0, 16);
    const backupFile = path.join(storageDir, '.backups', 'linux', `code-${hashId}.png`);
    const currentHash = sha256File(codePng);
    if (!fs.existsSync(backupFile) && currentHash !== christmasHash) {
      fs.mkdirSync(path.dirname(backupFile), { recursive: true });
      fs.copyFileSync(codePng, backupFile);
    }
    if (currentHash !== christmasHash && tryCopyFile(png512Src, codePng, storageDir)) {
      assetsChanged++;
    }
  }

  // Swap user-writable out/media/code-icon.svg (VS Code top-left titlebar corner icon) when enabled.
  const enableTitlebar = opts?.titlebarIcon ?? state.titlebarIcon ?? true;
  const titlebarOutcome = enableTitlebar
    ? applyTitlebarIcon(storageDir, { runtime, platform: 'linux' })
    : revertTitlebarIcon(storageDir, { runtime, platform: 'linux' });

  if (desktopChanged > 0 || assetsChanged > 0 || !state.active) {
    refreshLinuxDesktop(opts);
  }

  state.active = true;
  state.titlebarIcon = enableTitlebar;
  if (runtime) {
    state.runtime = { ...state.runtime, ...runtime };
  }
  state.last_sync = new Date().toISOString();
  saveState(storageDir, state);

  const summary: IconOperationSummary = {
    platform: 'linux',
    supported: true,
    shortcuts_found: targets.length,
    shortcuts_changed: desktopChanged,
    shortcuts_skipped_readonly: skippedReadonly,
    assets_changed: assetsChanged,
    win32_changed: 0,
    linux_desktop_changed: desktopChanged,
    titlebar_changed: titlebarOutcome.changed,
    titlebar_skipped_readonly: titlebarOutcome.skippedReadonly,
  };
  appendLog(storageDir, `apply-linux ${JSON.stringify(summary)}`);
  return summary;
}

export function revertLinuxToDefault(
  storageDir: string,
  opts?: LinuxEnvOptions
): IconOperationSummary {
  const env = resolveLinuxEnv(opts);
  const state = loadState(storageDir);
  const runtime = opts?.runtime || state.runtime;

  let desktopRestored = 0;
  let skippedReadonly = 0;
  let assetsRestored = 0;
  const trackedCount = Object.keys(state.linuxDesktopEntries).length;

  const handledPaths = new Set<string>();

  for (const [destPath, record] of Object.entries(state.linuxDesktopEntries)) {
    handledPaths.add(destPath);
    if (!fs.existsSync(destPath)) {
      continue;
    }

    try {
      const content = fs.readFileSync(destPath, 'utf8');
      const parsed = parseDesktopFile(content);

      if (record.createdOverride) {
        if (parsed.managed || content.includes(LINUX_ICON_NAME)) {
          fs.unlinkSync(destPath);
          delete state.linuxDesktopEntries[destPath];
          desktopRestored++;
        }
      } else {
        const restored = rewriteDesktopIcons(content, record.originalIcons, {
          addManagedMarker: false,
          stripManagedMarker: true,
        });
        let mode: number | undefined;
        try {
          mode = fs.statSync(destPath).mode & 0o777;
        } catch {
          mode = undefined;
        }
        if (writeTextIfChangedAtomic(destPath, restored, mode)) {
          desktopRestored++;
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
        skippedReadonly++;
        appendLog(storageDir, `skipped protected desktop restore (${code}): ${destPath}`);
      } else {
        throw err;
      }
    }
  }

  // Also clean up any orphaned managed overrides in ~/.local/share/applications if state.json was ever lost.
  const userAppsDir = path.join(env.xdgDataHome, 'applications');
  if (fs.existsSync(userAppsDir)) {
    try {
      for (const entry of fs.readdirSync(userAppsDir, { withFileTypes: true })) {
        if (!entry.name.endsWith('.desktop') || !entry.isFile()) {
          continue;
        }
        const fullPath = path.join(userAppsDir, entry.name);
        if (handledPaths.has(fullPath)) {
          continue;
        }
        try {
          const content = fs.readFileSync(fullPath, 'utf8');
          if (parseDesktopFile(content).managed) {
            fs.unlinkSync(fullPath);
            desktopRestored++;
          }
        } catch {
          // Ignore unreadable entries.
        }
      }
    } catch {
      // Ignore.
    }
  }

  // Restore any user-writable resources/linux/code.png backups.
  const codePngPaths = findWritableLinuxCodePngPaths(runtime);
  for (const codePng of codePngPaths) {
    const hashId = crypto.createHash('sha256').update(codePng).digest('hex').slice(0, 16);
    const backupFile = path.join(storageDir, '.backups', 'linux', `code-${hashId}.png`);
    if (fs.existsSync(backupFile)) {
      if (
        (!fs.existsSync(codePng) || sha256File(backupFile) !== sha256File(codePng)) &&
        tryCopyFile(backupFile, codePng, storageDir)
      ) {
        assetsRestored++;
      }
    }
  }

  // Remove installed hicolor Christmas icons cleanly.
  const iconPaths = new Set([
    ...state.linuxInstalledIcons,
    path.join(env.xdgDataHome, 'icons', 'hicolor', '512x512', 'apps', `${LINUX_ICON_NAME}.png`),
    path.join(env.xdgDataHome, 'icons', 'hicolor', '128x128', 'apps', `${LINUX_ICON_NAME}.png`),
  ]);
  for (const iconPath of iconPaths) {
    if (fs.existsSync(iconPath)) {
      try {
        fs.unlinkSync(iconPath);
        assetsRestored++;
      } catch {
        // Non-fatal.
      }
    }
  }

  // Restore out/media/code-icon.svg if backed up.
  const titlebarOutcome = revertTitlebarIcon(storageDir, { runtime, platform: 'linux' });

  if (desktopRestored > 0 || assetsRestored > 0 || state.active) {
    refreshLinuxDesktop(opts);
  }

  state.active = false;
  state.linuxInstalledIcons = [];
  state.last_sync = new Date().toISOString();
  saveState(storageDir, state);

  const summary: IconOperationSummary = {
    platform: 'linux',
    supported: true,
    shortcuts_found: Math.max(trackedCount, desktopRestored),
    shortcuts_changed: desktopRestored,
    shortcuts_skipped_readonly: skippedReadonly,
    assets_changed: assetsRestored,
    win32_changed: 0,
    linux_desktop_changed: desktopRestored,
    titlebar_changed: titlebarOutcome.changed,
    titlebar_skipped_readonly: titlebarOutcome.skippedReadonly,
  };
  appendLog(storageDir, `revert-linux ${JSON.stringify(summary)}`);
  return summary;
}

function systemdExecQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function removeCrontabEntry(runCommand: CommandRunner): boolean {
  const existing = runCommand('crontab', ['-l']);
  if (!existing.ok) {
    return false;
  }
  const lines = existing.stdout.split(/\r?\n/);
  const filtered = lines.filter((line) => !line.includes(LINUX_CRON_MARKER));
  if (filtered.length === lines.length) {
    return false;
  }
  const next = filtered.join('\n').trim();
  if (!next) {
    runCommand('crontab', ['-r']);
  } else {
    runCommand('crontab', ['-'], `${next}\n`);
  }
  return true;
}

function installCrontabEntry(runCommand: CommandRunner, scriptPath: string): boolean {
  const existing = runCommand('crontab', ['-l']);
  const currentLines = existing.ok
    ? existing.stdout.split(/\r?\n/).filter((line) => line.trim() !== '' && !line.includes(LINUX_CRON_MARKER))
    : [];
  const cronLine = `5 0 * * * /bin/sh ${posixShellQuote(scriptPath)} >/dev/null 2>&1 ${LINUX_CRON_MARKER}`;
  currentLines.push(cronLine);
  const res = runCommand('crontab', ['-'], `${currentLines.join('\n')}\n`);
  return res.ok;
}

export function installLinuxSchedule(storageDir: string, opts?: LinuxEnvOptions): ScheduleResult {
  const env = resolveLinuxEnv(opts);
  const scriptPath = path.join(path.resolve(storageDir), 'runner', 'run-sync.sh');
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Scheduled runner script missing: ${scriptPath}`);
  }

  const systemdDir = path.join(env.xdgConfigHome, 'systemd', 'user');
  const servicePath = path.join(systemdDir, `${LINUX_SYSTEMD_UNIT}.service`);
  const timerPath = path.join(systemdDir, `${LINUX_SYSTEMD_UNIT}.timer`);
  const autostartPath = path.join(env.xdgConfigHome, 'autostart', 'vsc-christmas-sync.desktop');

  const serviceContent = [
    '[Unit]',
    'Description=VSC Christmas seasonal icon sync',
    '',
    '[Service]',
    'Type=oneshot',
    `ExecStart=/bin/sh ${systemdExecQuote(scriptPath)}`,
    '',
  ].join('\n');

  const timerContent = [
    '[Unit]',
    'Description=VSC Christmas daily and login seasonal icon sync timer',
    '',
    '[Timer]',
    'OnCalendar=*-*-* 00:05:00',
    'OnStartupSec=15s',
    'Persistent=true',
    '',
    '[Install]',
    'WantedBy=timers.target',
    '',
  ].join('\n');

  // Primary: systemd --user timer (handles both login and daily midnight + missed runs via Persistent=true).
  try {
    writeTextIfChangedAtomic(servicePath, serviceContent, 0o644);
    writeTextIfChangedAtomic(timerPath, timerContent, 0o644);

    const reload = env.runCommand('systemctl', ['--user', 'daemon-reload']);
    if (reload.ok) {
      const enable = env.runCommand('systemctl', ['--user', 'enable', '--now', `${LINUX_SYSTEMD_UNIT}.timer`]);
      if (enable.ok) {
        // Clean up fallback mechanisms if systemd user timer succeeded.
        if (fs.existsSync(autostartPath)) {
          try {
            fs.unlinkSync(autostartPath);
          } catch {
            // Non-fatal.
          }
        }
        removeCrontabEntry(env.runCommand);
        return { status: 'REGISTERED', mechanism: 'systemd-user' };
      }
    }
  } catch {
    // Fall through to XDG autostart + crontab fallback.
  }

  // Clean up unused systemd unit files when falling back.
  for (const unitFile of [servicePath, timerPath]) {
    if (fs.existsSync(unitFile)) {
      try {
        fs.unlinkSync(unitFile);
      } catch {
        // Ignore.
      }
    }
  }

  // Fallback: XDG Autostart (runs at desktop login) + user crontab (daily 00:05).
  const autostartContent = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=VSC Christmas Icon Sync',
    'Comment=Automatically syncs the VS Code seasonal Christmas icon on login',
    `Exec=/bin/sh ${systemdExecQuote(scriptPath)}`,
    'Hidden=false',
    'NoDisplay=true',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
  writeTextIfChangedAtomic(autostartPath, autostartContent, 0o644);

  const cronOk = installCrontabEntry(env.runCommand, scriptPath);
  return {
    status: 'REGISTERED',
    mechanism: cronOk ? 'xdg-autostart+crontab' : 'xdg-autostart',
    warning: cronOk ? undefined : 'systemd --user and crontab unavailable; installed XDG autostart login sync.',
  };
}

export function uninstallLinuxSchedule(opts?: LinuxEnvOptions): string {
  const env = resolveLinuxEnv(opts);
  let removedAny = false;

  const systemdDir = path.join(env.xdgConfigHome, 'systemd', 'user');
  const servicePath = path.join(systemdDir, `${LINUX_SYSTEMD_UNIT}.service`);
  const timerPath = path.join(systemdDir, `${LINUX_SYSTEMD_UNIT}.timer`);
  const autostartPath = path.join(env.xdgConfigHome, 'autostart', 'vsc-christmas-sync.desktop');

  if (fs.existsSync(timerPath) || fs.existsSync(servicePath)) {
    env.runCommand('systemctl', ['--user', 'disable', '--now', `${LINUX_SYSTEMD_UNIT}.timer`]);
    for (const unitFile of [timerPath, servicePath]) {
      if (fs.existsSync(unitFile)) {
        try {
          fs.unlinkSync(unitFile);
          removedAny = true;
        } catch {
          // Ignore.
        }
      }
    }
    env.runCommand('systemctl', ['--user', 'daemon-reload']);
  }

  if (fs.existsSync(autostartPath)) {
    try {
      fs.unlinkSync(autostartPath);
      removedAny = true;
    } catch {
      // Ignore.
    }
  }

  if (removeCrontabEntry(env.runCommand)) {
    removedAny = true;
  }

  return removedAny ? 'REMOVED' : 'NOT_FOUND';
}
