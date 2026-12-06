import { parseIsoDate, formatIsoDate, seasonWindow, thanksgivingDate, isInSeason } from './dateWindow';
import {
  applyChristmasIcon,
  defaultExtensionsDir,
  defaultStorageDir,
  discoverVscodeShortcuts,
  installScheduledTask,
  isExtensionInstalled,
  loadState,
  revertToDefault,
  syncForDate,
  uninstallScheduledTask,
} from './iconManager';
import { isSeasonalMode, SeasonalMode } from './types';

function parseArgs(argv: string[]): {
  command: string;
  date?: Date;
  storageDir: string;
  extensionsDir?: string;
  mode?: SeasonalMode;
} {
  let command = 'sync';
  let date: Date | undefined;
  let storageDir = defaultStorageDir();
  let extensionsDir: string | undefined;
  let mode: SeasonalMode | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('-') && i === 0) {
      command = arg;
    } else if (arg === '--date' && argv[i + 1]) {
      date = parseIsoDate(argv[++i]);
    } else if (arg === '--storage' && argv[i + 1]) {
      storageDir = argv[++i];
    } else if (arg === '--extensions-dir' && argv[i + 1]) {
      extensionsDir = argv[++i];
    } else if (arg === '--mode' && argv[i + 1]) {
      const candidate = argv[++i];
      if (!isSeasonalMode(candidate)) {
        throw new Error(`Invalid --mode value (expected auto, forceOn, or forceOff): ${candidate}`);
      }
      mode = candidate;
    }
  }
  return { command, date, storageDir, extensionsDir, mode };
}

function main(): void {
  const { command, date, storageDir, extensionsDir, mode } = parseArgs(process.argv.slice(2));
  const targetDate = date ?? new Date();

  switch (command) {
    case 'apply':
      console.log(JSON.stringify({ mode: 'christmas', ...applyChristmasIcon(storageDir) }, null, 2));
      break;
    case 'revert':
      console.log(JSON.stringify({ mode: 'default', ...revertToDefault(storageDir) }, null, 2));
      break;
    case 'install-schedule':
      console.log(JSON.stringify(installScheduledTask(storageDir), null, 2));
      break;
    case 'uninstall-task': {
      const taskStatus = uninstallScheduledTask();
      const reverted = revertToDefault(storageDir);
      console.log(JSON.stringify({ task: taskStatus, revert: reverted }, null, 2));
      break;
    }
    case 'status': {
      const { start, end } = seasonWindow(targetDate.getFullYear());
      console.log(
        JSON.stringify(
          {
            platform: process.platform,
            date: formatIsoDate(targetDate),
            thanksgiving: formatIsoDate(thanksgivingDate(targetDate.getFullYear())),
            season_start: formatIsoDate(start),
            season_end: formatIsoDate(end),
            in_season: isInSeason(targetDate),
            storageDir,
            installed: isExtensionInstalled(extensionsDir ?? defaultExtensionsDir()),
            state: loadState(storageDir),
            shortcuts: discoverVscodeShortcuts(),
          },
          null,
          2
        )
      );
      break;
    }
    case 'sync':
    default: {
      if (extensionsDir && !isExtensionInstalled(extensionsDir)) {
        const reverted = revertToDefault(storageDir);
        const taskStatus = uninstallScheduledTask();
        console.log(JSON.stringify({ mode: 'uninstalled-cleanup', task: taskStatus, ...reverted }, null, 2));
        break;
      }
      // Respect persisted configMode unless explicitly overridden via --mode.
      console.log(JSON.stringify(syncForDate(storageDir, targetDate, mode), null, 2));
      break;
    }
  }
}

main();
