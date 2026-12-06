export type SeasonalMode = 'auto' | 'forceOn' | 'forceOff';
export type VscodeEdition = 'stable' | 'insiders';

export interface RuntimeContext {
  execPath?: string;
  appRoot?: string;
  appName?: string;
  edition?: VscodeEdition;
}

export interface ShortcutEntry {
  path: string;
  target: string;
  icon: string;
}

export interface LinuxDesktopTarget {
  /** Destination path written/modified (e.g. ~/.local/share/applications/com.microsoft.VSCode.desktop or ~/Desktop/code.desktop) */
  path: string;
  /** Source .desktop path that was copied/modified */
  sourcePath: string;
  /** True if this override file was created by VSC Christmas (so revert removes it cleanly) */
  createdOverride: boolean;
  /** Desktop entry filename (e.g. com.microsoft.VSCode.desktop) */
  desktopId: string;
  /** Original Icon= values keyed by INI section name */
  originalIcons: Record<string, string>;
}

export interface PersistedState {
  version: number;
  active: boolean;
  configMode: SeasonalMode;
  runtime?: RuntimeContext;
  /** Windows .lnk shortcut backups keyed by lowercased shortcut path */
  shortcuts: Record<string, { path: string; original_icon: string }>;
  /** Linux .desktop backups/overrides keyed by target path */
  linuxDesktopEntries: Record<string, LinuxDesktopTarget>;
  /** Linux hicolor icon paths installed by VSC Christmas */
  linuxInstalledIcons: string[];
  last_sync: string | null;
}

export interface IconOperationSummary {
  platform: NodeJS.Platform;
  supported: boolean;
  shortcuts_found: number;
  shortcuts_changed: number;
  shortcuts_skipped_readonly: number;
  assets_changed: number;
  /** Backwards-compatible alias for Windows asset updates */
  win32_changed: number;
  /** Number of Linux .desktop files created/updated/restored */
  linux_desktop_changed: number;
}

export interface SyncResult extends IconOperationSummary {
  mode: 'christmas' | 'default';
  configMode: SeasonalMode;
  date: string;
  thanksgiving: string;
  season_start: string;
  season_end: string;
  in_season: boolean;
}

export interface ScheduleResult {
  status: string;
  mechanism: string;
  warning?: string;
}

export function isSeasonalMode(value: unknown): value is SeasonalMode {
  return value === 'auto' || value === 'forceOn' || value === 'forceOff';
}
