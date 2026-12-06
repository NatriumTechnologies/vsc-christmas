import { formatIsoDate, isInSeason, seasonWindow, thanksgivingDate } from './dateWindow';
import {
  applyLinuxChristmasIcon,
  discoverLinuxDesktopTargets,
  DiscoveredLinuxDesktop,
  installLinuxSchedule,
  LinuxEnvOptions,
  revertLinuxToDefault,
  uninstallLinuxSchedule,
} from './linuxIconManager';
import {
  defaultExtensionsDir,
  defaultStorageDir,
  detectVscodeEdition,
  ensureStorageSeeded,
  EXTENSION_ID,
  isExtensionInstalled,
  loadState,
  saveState,
  TASK_NAME,
} from './storage';
import { applyTitlebarIconElevated, findTitlebarIconPaths } from './titlebarIcon';
import {
  IconOperationSummary,
  PersistedState,
  RuntimeContext,
  ScheduleResult,
  SeasonalMode,
  ShortcutEntry,
  SyncResult,
} from './types';
import {
  applyWindowsChristmasIcon,
  discoverWindowsVscodeShortcuts,
  findVscodeDirs,
  installWindowsSchedule,
  revertWindowsToDefault,
  uninstallWindowsSchedule,
  WindowsEnvOptions,
} from './windowsIconManager';

export {
  applyTitlebarIconElevated,
  defaultExtensionsDir,
  defaultStorageDir,
  detectVscodeEdition,
  ensureStorageSeeded,
  EXTENSION_ID,
  findTitlebarIconPaths,
  findVscodeDirs,
  isExtensionInstalled,
  loadState,
  TASK_NAME,
};

export type {
  DiscoveredLinuxDesktop,
  IconOperationSummary,
  LinuxEnvOptions,
  PersistedState,
  RuntimeContext,
  ScheduleResult,
  SeasonalMode,
  ShortcutEntry,
  SyncResult,
  WindowsEnvOptions,
};

export interface PlatformSyncOptions {
  platform?: NodeJS.Platform;
  runtime?: RuntimeContext;
  titlebarIcon?: boolean;
  windows?: WindowsEnvOptions;
  linux?: LinuxEnvOptions;
}

export function isSupportedPlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' || platform === 'linux';
}

function unsupportedSummary(platform: NodeJS.Platform): IconOperationSummary {
  return {
    platform,
    supported: false,
    shortcuts_found: 0,
    shortcuts_changed: 0,
    shortcuts_skipped_readonly: 0,
    assets_changed: 0,
    win32_changed: 0,
    linux_desktop_changed: 0,
    titlebar_changed: 0,
    titlebar_skipped_readonly: 0,
  };
}

export function discoverVscodeShortcuts(opts?: PlatformSyncOptions): ShortcutEntry[] {
  const platform = opts?.platform ?? process.platform;
  if (platform === 'win32') {
    return discoverWindowsVscodeShortcuts({
      ...opts?.windows,
      runtime: opts?.runtime ?? opts?.windows?.runtime,
    });
  }
  if (platform === 'linux') {
    const entries = discoverLinuxDesktopTargets({
      ...opts?.linux,
      runtime: opts?.runtime ?? opts?.linux?.runtime,
    });
    return entries.map((entry) => ({
      path: entry.destPath,
      target: entry.sourcePath,
      icon: entry.currentIcons['Desktop Entry'] || '',
    }));
  }
  return [];
}

export function applyChristmasIcon(
  storageDir: string,
  opts?: PlatformSyncOptions
): IconOperationSummary {
  const platform = opts?.platform ?? process.platform;
  if (platform === 'win32') {
    return applyWindowsChristmasIcon(storageDir, {
      ...opts?.windows,
      runtime: opts?.runtime ?? opts?.windows?.runtime,
      titlebarIcon: opts?.titlebarIcon ?? opts?.windows?.titlebarIcon,
    });
  }
  if (platform === 'linux') {
    return applyLinuxChristmasIcon(storageDir, {
      ...opts?.linux,
      runtime: opts?.runtime ?? opts?.linux?.runtime,
      titlebarIcon: opts?.titlebarIcon ?? opts?.linux?.titlebarIcon,
    });
  }
  return unsupportedSummary(platform);
}

export function revertToDefault(
  storageDir: string,
  opts?: PlatformSyncOptions
): IconOperationSummary {
  const platform = opts?.platform ?? process.platform;
  if (platform === 'win32') {
    return revertWindowsToDefault(storageDir, {
      ...opts?.windows,
      runtime: opts?.runtime ?? opts?.windows?.runtime,
    });
  }
  if (platform === 'linux') {
    return revertLinuxToDefault(storageDir, {
      ...opts?.linux,
      runtime: opts?.runtime ?? opts?.linux?.runtime,
    });
  }
  return unsupportedSummary(platform);
}

export function syncForDate(
  storageDir: string,
  checkDate: Date = new Date(),
  configMode?: SeasonalMode,
  opts?: PlatformSyncOptions
): SyncResult {
  const existingState = loadState(storageDir);
  const resolvedMode: SeasonalMode = configMode ?? existingState.configMode ?? 'auto';
  const resolvedTitlebarIcon = opts?.titlebarIcon ?? existingState.titlebarIcon ?? true;
  const mergedRuntime = opts?.runtime
    ? { ...existingState.runtime, ...opts.runtime }
    : existingState.runtime;

  if (
    existingState.configMode !== resolvedMode ||
    existingState.titlebarIcon !== resolvedTitlebarIcon ||
    opts?.runtime
  ) {
    existingState.configMode = resolvedMode;
    existingState.titlebarIcon = resolvedTitlebarIcon;
    if (mergedRuntime) {
      existingState.runtime = mergedRuntime;
    }
    saveState(storageDir, existingState);
  }

  const year = checkDate.getFullYear();
  const tg = thanksgivingDate(year);
  const { start, end } = seasonWindow(year);
  const inSeason = isInSeason(checkDate);

  const shouldEnable =
    resolvedMode === 'forceOn' ? true : resolvedMode === 'forceOff' ? false : inSeason;

  const mergedOpts: PlatformSyncOptions = {
    ...opts,
    runtime: mergedRuntime,
    titlebarIcon: resolvedTitlebarIcon,
  };
  const outcome = shouldEnable
    ? applyChristmasIcon(storageDir, mergedOpts)
    : revertToDefault(storageDir, mergedOpts);

  return {
    mode: shouldEnable ? 'christmas' : 'default',
    configMode: resolvedMode,
    date: formatIsoDate(checkDate),
    thanksgiving: formatIsoDate(tg),
    season_start: formatIsoDate(start),
    season_end: formatIsoDate(end),
    in_season: inSeason,
    ...outcome,
  };
}

export function installScheduledTask(
  storageDir: string,
  opts?: PlatformSyncOptions
): ScheduleResult {
  const platform = opts?.platform ?? process.platform;
  if (platform === 'win32') {
    return installWindowsSchedule(storageDir, opts?.windows);
  }
  if (platform === 'linux') {
    return installLinuxSchedule(storageDir, opts?.linux);
  }
  return { status: 'SKIPPED_UNSUPPORTED_PLATFORM', mechanism: 'none' };
}

export function uninstallScheduledTask(opts?: PlatformSyncOptions): string {
  const platform = opts?.platform ?? process.platform;
  if (platform === 'win32') {
    return uninstallWindowsSchedule(opts?.windows);
  }
  if (platform === 'linux') {
    return uninstallLinuxSchedule(opts?.linux);
  }
  return 'SKIPPED_UNSUPPORTED_PLATFORM';
}
