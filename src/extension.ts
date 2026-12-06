import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { formatIsoDate, isInSeason, msUntilNextMidnight, seasonWindow, thanksgivingDate } from './dateWindow';
import {
  applyTitlebarIconElevated,
  detectVscodeEdition,
  discoverVscodeShortcuts,
  ensureStorageSeeded,
  EXTENSION_ID,
  findVscodeDirs,
  installScheduledTask,
  isExtensionInstalled,
  isSupportedPlatform,
  loadState,
  revertToDefault,
  RuntimeContext,
  SeasonalMode,
  syncForDate,
  uninstallScheduledTask,
} from './iconManager';

let midnightTimer: NodeJS.Timeout | undefined;
let heartbeatTimer: NodeJS.Timeout | undefined;
let cleanupState: { storageDir: string; extensionsRoot?: string; runtime?: RuntimeContext } | undefined;

const HEARTBEAT_INTERVAL_MS = 15 * 60 * 1000; // 15 min calendar check for sleep/hibernate wake

function getConfig(): { mode: SeasonalMode; backgroundSchedule: boolean; titlebarIcon: boolean } {
  const cfg = vscode.workspace.getConfiguration('vscChristmas');
  return {
    mode: cfg.get<SeasonalMode>('mode', 'auto'),
    backgroundSchedule: cfg.get<boolean>('backgroundSchedule', true),
    titlebarIcon: cfg.get<boolean>('titlebarIcon', true),
  };
}

function buildRuntimeContext(): RuntimeContext {
  const raw: RuntimeContext = {
    execPath: process.execPath,
    appRoot: vscode.env.appRoot,
    appName: vscode.env.appName,
  };
  return {
    ...raw,
    edition: detectVscodeEdition(raw),
  };
}

function cleanupIfUninstalled(
  storageDir: string,
  extensionsRoot: string,
  runtime?: RuntimeContext,
  output?: vscode.OutputChannel
): boolean {
  if (!isSupportedPlatform()) {
    return false;
  }
  if (!isExtensionInstalled(extensionsRoot)) {
    const reverted = revertToDefault(storageDir, { runtime });
    let taskRes = 'NOT_ATTEMPTED';
    try {
      taskRes = uninstallScheduledTask();
    } catch (err) {
      taskRes = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
    }
    output?.appendLine(`[uninstall-cleanup] task=${taskRes} revert=${JSON.stringify(reverted)}`);
    return true;
  }
  return false;
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('VSC Christmas');
  const storageDir = context.globalStorageUri.fsPath;
  const runtime = buildRuntimeContext();
  const resolvedExtPath = path.resolve(context.extensionPath);
  const isGalleryOrInstalledRoot = path.basename(resolvedExtPath).toLowerCase().startsWith(`${EXTENSION_ID}-`);
  const extensionsRoot = isGalleryOrInstalledRoot ? path.dirname(resolvedExtPath) : undefined;
  cleanupState = { storageDir, extensionsRoot, runtime };

  let uninstallHandled = false;
  let lastSyncedDate = formatIsoDate(new Date());
  let suppressConfigEvents = 0;
  let promptedTitlebarThisSession = false;
  let syncQueue: Promise<void> = Promise.resolve();

  const enqueue = (task: () => Promise<void> | void): Promise<void> => {
    const next = syncQueue.then(
      () => new Promise<void>((resolve) => setImmediate(() => Promise.resolve(task()).finally(resolve)))
    );
    syncQueue = next.catch(() => {
      // Keep queue alive if an unexpected error escapes.
    });
    return next;
  };

  const runSync = (options: {
    showToast: boolean;
    reason: string;
    overrideMode?: SeasonalMode;
    overrideBackgroundSchedule?: boolean;
  }): Promise<void> =>
    enqueue(() => {
      if (!isSupportedPlatform()) {
        if (options.showToast) {
          vscode.window.showWarningMessage(
            `VSC Christmas supports Windows and Linux desktops (current platform: ${process.platform}).`
          );
        }
        return;
      }

      if (uninstallHandled) {
        return;
      }

      try {
        ensureStorageSeeded(context.extensionPath, storageDir, runtime);
        const cfg = getConfig();
        const mode = options.overrideMode ?? cfg.mode;
        const backgroundSchedule = options.overrideBackgroundSchedule ?? cfg.backgroundSchedule;
        const titlebarIcon = cfg.titlebarIcon;
        const now = new Date();
        const result = syncForDate(storageDir, now, mode, { runtime, titlebarIcon });
        lastSyncedDate = result.date;
        output.appendLine(`[sync:${options.reason}] ${JSON.stringify(result)}`);

        // Isolate background schedule registration so OS/GPO restrictions never break icon syncing.
        try {
          if (backgroundSchedule) {
            const schedRes = installScheduledTask(storageDir);
            output.appendLine(`[schedule:install] ${JSON.stringify(schedRes)}`);
          } else {
            const schedRes = uninstallScheduledTask();
            output.appendLine(`[schedule:remove] ${schedRes}`);
          }
        } catch (schedErr) {
          output.appendLine(
            `[schedule:warning] ${schedErr instanceof Error ? schedErr.message : String(schedErr)}`
          );
        }

        if (result.titlebar_changed > 0) {
          void Promise.resolve(
            vscode.window.showInformationMessage(
              `VSC Christmas: Updated the titlebar corner icon (${result.mode === 'christmas' ? 'Christmas' : 'Default'}). Reload VS Code to display it.`,
              'Reload Window'
            )
          ).then((choice) => {
            if (choice === 'Reload Window') {
              void vscode.commands.executeCommand('workbench.action.reloadWindow');
            }
          });
        } else if (
          result.mode === 'christmas' &&
          titlebarIcon &&
          result.titlebar_skipped_readonly > 0 &&
          !promptedTitlebarThisSession &&
          !context.globalState?.get<boolean>('vscChristmas.titlebarPromptDismissed')
        ) {
          promptedTitlebarThisSession = true;
          void Promise.resolve(
            vscode.window.showInformationMessage(
              'VSC Christmas: Your VS Code install is system-wide. Grant one-time permission to also update the top-left corner icon?',
              'Enable Corner Icon',
              "Don't Ask Again"
            )
          ).then((choice) => {
            if (choice === 'Enable Corner Icon') {
              void vscode.commands.executeCommand('vscChristmas.applyTitlebarElevated');
            } else if (choice === "Don't Ask Again") {
              void context.globalState?.update('vscChristmas.titlebarPromptDismissed', true);
            }
          });
        }

        if (options.showToast) {
          const label = result.mode === 'christmas' ? 'Christmas icon active' : 'Default VS Code icon active';
          const skippedNote =
            result.shortcuts_skipped_readonly > 0
              ? ` (${result.shortcuts_skipped_readonly} read-only system shortcut(s) skipped)`
              : '';
          const restartHint =
            result.shortcuts_changed > 0 || result.linux_desktop_changed > 0
              ? ' Close and reopen VS Code if the taskbar icon is still cached.'
              : '';
          vscode.window.showInformationMessage(
            `VSC Christmas: ${label} (${result.season_start} through ${result.season_end})${skippedNote}.${restartHint}`
          );
        }
      } catch (err) {
        output.appendLine(`[error:${options.reason}] ${String(err)}`);
        if (options.showToast) {
          vscode.window.showErrorMessage(
            `VSC Christmas failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    });

  const scheduleMidnightSync = (): void => {
    if (midnightTimer) {
      clearTimeout(midnightTimer);
    }
    const delay = msUntilNextMidnight();
    midnightTimer = setTimeout(() => {
      void runSync({ showToast: false, reason: 'midnight' }).finally(() => {
        if (!uninstallHandled) {
          scheduleMidnightSync();
        }
      });
    }, delay);
  };

  const checkDateRollover = (reason: string): void => {
    if (uninstallHandled || !isSupportedPlatform()) {
      return;
    }
    const todayIso = formatIsoDate(new Date());
    if (todayIso !== lastSyncedDate) {
      void runSync({ showToast: false, reason });
    }
  };

  const triggerUninstallCheck = (): void => {
    if (!extensionsRoot || !isSupportedPlatform()) {
      return;
    }
    void enqueue(() => {
      if (uninstallHandled) {
        if (isExtensionInstalled(extensionsRoot)) {
          uninstallHandled = false;
          void runSync({ showToast: false, reason: 'reinstalled' });
          scheduleMidnightSync();
          if (!heartbeatTimer) {
            heartbeatTimer = setInterval(() => checkDateRollover('heartbeat-new-day'), HEARTBEAT_INTERVAL_MS);
          }
        }
        return;
      }
      if (cleanupIfUninstalled(storageDir, extensionsRoot, runtime, output)) {
        uninstallHandled = true;
        if (midnightTimer) {
          clearTimeout(midnightTimer);
          midnightTimer = undefined;
        }
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = undefined;
        }
      }
    });
  };

  let watcher: fs.FSWatcher | undefined;
  let watchDebounce: NodeJS.Timeout | undefined;
  if (extensionsRoot && isSupportedPlatform() && fs.existsSync(extensionsRoot)) {
    try {
      watcher = fs.watch(extensionsRoot, (_event, filename) => {
        if (
          uninstallHandled ||
          (filename &&
            filename !== '.obsolete' &&
            !filename.toLowerCase().startsWith(EXTENSION_ID))
        ) {
          return;
        }
        if (watchDebounce) {
          clearTimeout(watchDebounce);
        }
        watchDebounce = setTimeout(() => {
          triggerUninstallCheck();
        }, 400);
      });
    } catch {
      // Extension change events and scheduled CLI sync still handle uninstall cleanup.
    }
  }

  const updateSettingSilently = async (key: string, value: unknown): Promise<void> => {
    suppressConfigEvents++;
    try {
      await vscode.workspace.getConfiguration('vscChristmas').update(key, value, vscode.ConfigurationTarget.Global);
    } finally {
      // Allow VS Code's synchronous/microtask onDidChangeConfiguration callback to clear safely.
      setTimeout(() => {
        suppressConfigEvents = Math.max(0, suppressConfigEvents - 1);
      }, 250);
    }
  };

  context.subscriptions.push(
    output,
    vscode.commands.registerCommand('vscChristmas.sync', () =>
      runSync({ showToast: true, reason: 'manual-command' })
    ),
    vscode.commands.registerCommand('vscChristmas.forceApply', async () => {
      await updateSettingSilently('mode', 'forceOn');
      await runSync({ showToast: true, reason: 'forceApply', overrideMode: 'forceOn' });
    }),
    vscode.commands.registerCommand('vscChristmas.forceRevert', async () => {
      await updateSettingSilently('mode', 'forceOff');
      await runSync({ showToast: true, reason: 'forceRevert', overrideMode: 'forceOff' });
    }),
    vscode.commands.registerCommand('vscChristmas.resetAuto', async () => {
      await updateSettingSilently('mode', 'auto');
      await runSync({ showToast: true, reason: 'resetAuto', overrideMode: 'auto' });
    }),
    vscode.commands.registerCommand('vscChristmas.applyTitlebarElevated', async () => {
      if (!isSupportedPlatform()) {
        vscode.window.showWarningMessage(
          `VSC Christmas supports Windows and Linux desktops (current platform: ${process.platform}).`
        );
        return;
      }
      await enqueue(() => {
        try {
          ensureStorageSeeded(context.extensionPath, storageDir, runtime);
          const { mode, titlebarIcon } = getConfig();
          const shouldEnable =
            titlebarIcon &&
            (mode === 'forceOn' ? true : mode === 'forceOff' ? false : isInSeason(new Date()));
          const desired: 'christmas' | 'default' = shouldEnable ? 'christmas' : 'default';
          const res = applyTitlebarIconElevated(storageDir, desired, {
            runtime,
            extraVscodeRoots: process.platform === 'win32' ? findVscodeDirs(runtime) : undefined,
          });
          output.appendLine(`[titlebar:elevated] ${JSON.stringify({ desired, ...res })}`);
          void Promise.resolve(
            vscode.window.showInformationMessage(
              `VSC Christmas: Titlebar corner icon updated to ${desired === 'christmas' ? 'Christmas' : 'Default'}. Reload VS Code to see it now.`,
              'Reload Window'
            )
          ).then((choice) => {
            if (choice === 'Reload Window') {
              void vscode.commands.executeCommand('workbench.action.reloadWindow');
            }
          });
        } catch (err) {
          output.appendLine(`[titlebar:elevated:error] ${String(err)}`);
          vscode.window.showErrorMessage(
            `VSC Christmas could not update titlebar corner icon: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      });
    }),
    vscode.commands.registerCommand('vscChristmas.uninstallTask', async () => {
      await updateSettingSilently('backgroundSchedule', false);
      await updateSettingSilently('mode', 'forceOff');
      await enqueue(() => {
        const taskRes = uninstallScheduledTask();
        const revertRes = syncForDate(storageDir, new Date(), 'forceOff', { runtime });
        output.appendLine(`[uninstallTask] task=${taskRes} revert=${JSON.stringify(revertRes)}`);
        vscode.window.showInformationMessage(
          `VSC Christmas: Background schedule ${taskRes}; default icon restored.`
        );
      });
    }),
    vscode.commands.registerCommand('vscChristmas.status', () => {
      const today = new Date();
      const { start, end } = seasonWindow(today.getFullYear());
      const state = loadState(storageDir);
      let shortcuts: unknown = [];
      try {
        shortcuts = discoverVscodeShortcuts({ runtime });
      } catch (err) {
        shortcuts = { error: err instanceof Error ? err.message : String(err) };
      }
      const { mode, backgroundSchedule, titlebarIcon } = getConfig();
      const info = {
        platform: process.platform,
        supported: isSupportedPlatform(),
        date: formatIsoDate(today),
        thanksgiving: formatIsoDate(thanksgivingDate(today.getFullYear())),
        season_start: formatIsoDate(start),
        season_end: formatIsoDate(end),
        in_season: isInSeason(today),
        config: { mode, backgroundSchedule, titlebarIcon },
        runtime,
        storageDir,
        state,
        shortcuts,
      };
      output.clear();
      output.appendLine(JSON.stringify(info, null, 2));
      output.show(true);
      vscode.window.showInformationMessage(
        `VSC Christmas: ${state.active ? 'Christmas' : 'Default'} icon (${formatIsoDate(start)} to ${formatIsoDate(end)}).`
      );
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('vscChristmas') && suppressConfigEvents === 0) {
        void runSync({ showToast: false, reason: 'config-changed' });
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        checkDateRollover('window-focus-new-day');
      }
    }),
    vscode.extensions.onDidChange(() => {
      triggerUninstallCheck();
    }),
    {
      dispose: () => {
        if (midnightTimer) {
          clearTimeout(midnightTimer);
          midnightTimer = undefined;
        }
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = undefined;
        }
        if (watchDebounce) {
          clearTimeout(watchDebounce);
          watchDebounce = undefined;
        }
        watcher?.close();
      },
    }
  );

  // Automatic zero-config sync immediately upon install, startup, or restart.
  void runSync({ showToast: false, reason: 'startup' });
  if (isSupportedPlatform()) {
    scheduleMidnightSync();
    heartbeatTimer = setInterval(() => checkDateRollover('heartbeat-new-day'), HEARTBEAT_INTERVAL_MS);
  }
}

export function deactivate(): void {
  if (midnightTimer) {
    clearTimeout(midnightTimer);
    midnightTimer = undefined;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }
  if (cleanupState?.extensionsRoot) {
    try {
      cleanupIfUninstalled(cleanupState.storageDir, cleanupState.extensionsRoot, cleanupState.runtime);
    } catch {
      // Ignore errors during host shutdown.
    }
  }
}
