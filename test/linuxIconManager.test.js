const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseIsoDate } = require('../out/dateWindow');
const {
  ensureStorageSeeded,
  loadState,
  syncForDate,
  installScheduledTask,
  uninstallScheduledTask,
} = require('../out/iconManager');
const {
  LINUX_MANAGED_MARKER,
  LINUX_ICON_NAME,
  discoverLinuxDesktopTargets,
  parseDesktopFile,
  refreshLinuxDesktop,
} = require('../out/linuxIconManager');

const PROJECT_ROOT = path.resolve(__dirname, '..');

const SAMPLE_SYSTEM_VSCODE_DESKTOP = `[Desktop Entry]
Name=Visual Studio Code
Comment=Code Editing. Redefined.
GenericName=Text Editor
Exec=/usr/share/code/code %F
Icon=vscode
Type=Application
StartupNotify=false
StartupWMClass=com.microsoft.VSCode
Categories=TextEditor;Development;IDE;
MimeType=application/x-code-workspace;
Actions=new-empty-window;
Keywords=vscode;

[Desktop Action new-empty-window]
Name=New Empty Window
Exec=/usr/share/code/code --new-window %F
Icon=vscode
`;

const SAMPLE_UNRELATED_DESKTOP = `[Desktop Entry]
Name=Cursor
Exec=/usr/bin/cursor %F
Icon=cursor
Type=Application
StartupWMClass=Cursor
`;

function createLinuxSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vsc-christmas-linux-'));
  const homeDir = path.join(root, 'home');
  const xdgDataHome = path.join(homeDir, '.local', 'share');
  const xdgConfigHome = path.join(homeDir, '.config');
  const desktopDir = path.join(homeDir, 'Desktop');
  const sysDataDir = path.join(root, 'usr-share');
  const sysAppsDir = path.join(sysDataDir, 'applications');
  const storageDir = path.join(xdgConfigHome, 'Code', 'User', 'globalStorage', 'natriumtechnologies.vsc-christmas');
  const fakeAppRoot = path.join(root, 'vscode-tarball', 'resources', 'app');
  const fakeLinuxCodePng = path.join(fakeAppRoot, 'resources', 'linux', 'code.png');
  const fakeTitlebarSvg = path.join(fakeAppRoot, 'out', 'media', 'code-icon.svg');

  fs.mkdirSync(sysAppsDir, { recursive: true });
  fs.mkdirSync(path.join(xdgDataHome, 'applications'), { recursive: true });
  fs.mkdirSync(desktopDir, { recursive: true });
  fs.mkdirSync(path.dirname(fakeLinuxCodePng), { recursive: true });
  fs.mkdirSync(path.dirname(fakeTitlebarSvg), { recursive: true });

  fs.writeFileSync(path.join(sysAppsDir, 'com.microsoft.VSCode.desktop'), SAMPLE_SYSTEM_VSCODE_DESKTOP, 'utf8');
  fs.writeFileSync(path.join(sysAppsDir, 'cursor.desktop'), SAMPLE_UNRELATED_DESKTOP, 'utf8');
  fs.writeFileSync(fakeLinuxCodePng, Buffer.from('original-default-code-png'));
  fs.writeFileSync(fakeTitlebarSvg, '<svg>original-default-titlebar-icon</svg>', 'utf8');

  const runtime = {
    execPath: path.join(root, 'vscode-tarball', 'code'),
    appRoot: fakeAppRoot,
    appName: 'Visual Studio Code',
    edition: 'stable',
  };
  fs.writeFileSync(runtime.execPath, '#!/bin/sh\n', { mode: 0o755 });

  return {
    root,
    homeDir,
    xdgDataHome,
    xdgConfigHome,
    desktopDir,
    sysDataDir,
    sysAppsDir,
    storageDir,
    fakeLinuxCodePng,
    fakeTitlebarSvg,
    runtime,
    linuxOpts(overrides = {}) {
      return {
        homeDir,
        xdgDataHome,
        xdgDataDirs: [sysDataDir],
        xdgConfigHome,
        desktopDir,
        runtime,
        skipCacheRefresh: true,
        ...overrides,
      };
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('Linux sync applies, survives idempotent restarts, self-heals after updates, and reverts cleanly', () => {
  const sb = createLinuxSandbox();
  try {
    // Also add a user Desktop shortcut with custom Exec flags and 0755 permissions
    const userDesktopShortcut = path.join(sb.desktopDir, 'VSCode.desktop');
    fs.writeFileSync(
      userDesktopShortcut,
      `[Desktop Entry]\nName=Visual Studio Code\nExec=/usr/share/code/code --ozone-platform=wayland %F\nIcon=vscode\nType=Application\nStartupWMClass=code\n`,
      { mode: 0o755 }
    );

    ensureStorageSeeded(PROJECT_ROOT, sb.storageDir, sb.runtime, 'linux');

    // Verify runner script was generated (and executable on POSIX filesystems)
    const runnerSh = path.join(sb.storageDir, 'runner', 'run-sync.sh');
    assert.equal(fs.existsSync(runnerSh), true);
    if (process.platform !== 'win32') {
      assert.ok((fs.statSync(runnerSh).mode & 0o111) !== 0);
    }

    // 1. In-season auto sync (Dec 6, 2026)
    const inSeason = syncForDate(sb.storageDir, parseIsoDate('2026-12-06'), 'auto', {
      platform: 'linux',
      runtime: sb.runtime,
      linux: sb.linuxOpts(),
    });
    assert.equal(inSeason.mode, 'christmas');
    assert.equal(inSeason.supported, true);
    assert.equal(inSeason.shortcuts_found, 2);
    assert.equal(inSeason.linux_desktop_changed, 2);

    const overridePath = path.join(sb.xdgDataHome, 'applications', 'com.microsoft.VSCode.desktop');
    const hicolor512 = path.join(sb.xdgDataHome, 'icons', 'hicolor', '512x512', 'apps', `${LINUX_ICON_NAME}.png`);
    assert.equal(fs.existsSync(overridePath), true);
    assert.equal(fs.existsSync(hicolor512), true);

    const overrideContent = fs.readFileSync(overridePath, 'utf8');
    assert.ok(overrideContent.startsWith(LINUX_MANAGED_MARKER));
    const parsedOverride = parseDesktopFile(overrideContent);
    assert.equal(parsedOverride.iconsBySection['Desktop Entry'], hicolor512);
    assert.equal(parsedOverride.iconsBySection['Desktop Action new-empty-window'], hicolor512);

    // Unrelated app must NEVER be copied or modified
    assert.equal(fs.existsSync(path.join(sb.xdgDataHome, 'applications', 'cursor.desktop')), false);

    // User Desktop shortcut keeps custom Exec flags + executable mode (on POSIX)
    const desktopParsed = parseDesktopFile(fs.readFileSync(userDesktopShortcut, 'utf8'));
    assert.equal(desktopParsed.iconsBySection['Desktop Entry'], hicolor512);
    assert.equal(desktopParsed.sections['Desktop Entry'].Exec, '/usr/share/code/code --ozone-platform=wayland %F');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(userDesktopShortcut).mode & 0o777, 0o755);
    }

    // Writable resources/linux/code.png and out/media/code-icon.svg were swapped
    assert.notDeepEqual(fs.readFileSync(sb.fakeLinuxCodePng), Buffer.from('original-default-code-png'));
    assert.equal(inSeason.titlebar_changed, 1);
    assert.ok(fs.readFileSync(sb.fakeTitlebarSvg, 'utf8').includes('data:image/png;base64,'));

    // 2. Simulated VS Code restart in season -> idempotent (0 unnecessary changes)
    const restartInSeason = syncForDate(sb.storageDir, parseIsoDate('2026-12-07'), 'auto', {
      platform: 'linux',
      runtime: sb.runtime,
      linux: sb.linuxOpts(),
    });
    assert.equal(restartInSeason.mode, 'christmas');
    assert.equal(restartInSeason.linux_desktop_changed, 0);
    assert.equal(restartInSeason.titlebar_changed, 0);
    assert.equal(loadState(sb.storageDir).active, true);

    // 3. System package updates /usr/share/applications/com.microsoft.VSCode.desktop -> restart picks up new MimeType while keeping Christmas icon
    fs.writeFileSync(
      path.join(sb.sysAppsDir, 'com.microsoft.VSCode.desktop'),
      SAMPLE_SYSTEM_VSCODE_DESKTOP.replace(
        'MimeType=application/x-code-workspace;',
        'MimeType=application/x-code-workspace;text/plain;'
      ),
      'utf8'
    );
    const afterPkgUpdate = syncForDate(sb.storageDir, parseIsoDate('2026-12-08'), 'auto', {
      platform: 'linux',
      runtime: sb.runtime,
      linux: sb.linuxOpts(),
    });
    assert.equal(afterPkgUpdate.linux_desktop_changed, 1);
    const refreshedText = fs.readFileSync(overridePath, 'utf8');
    assert.ok(refreshedText.includes('text/plain;'));
    assert.equal(parseDesktopFile(refreshedText).iconsBySection['Desktop Entry'], hicolor512);

    // 4. Out-of-season sync (Dec 26, 2026) -> cleanly removes created override, restores Desktop shortcut & code.png & removes hicolor icons
    const afterSeason = syncForDate(sb.storageDir, parseIsoDate('2026-12-26'), 'auto', {
      platform: 'linux',
      runtime: sb.runtime,
      linux: sb.linuxOpts(),
    });
    assert.equal(afterSeason.mode, 'default');
    assert.equal(fs.existsSync(overridePath), false, 'managed override should be deleted on revert');
    assert.equal(fs.existsSync(hicolor512), false, 'installed hicolor icon should be removed on revert');
    assert.deepEqual(fs.readFileSync(sb.fakeLinuxCodePng), Buffer.from('original-default-code-png'));
    assert.equal(fs.readFileSync(sb.fakeTitlebarSvg, 'utf8'), '<svg>original-default-titlebar-icon</svg>');
    assert.equal(afterSeason.titlebar_changed, 1);

    const restoredDesktop = parseDesktopFile(fs.readFileSync(userDesktopShortcut, 'utf8'));
    assert.equal(restoredDesktop.iconsBySection['Desktop Entry'], 'vscode');
    assert.equal(restoredDesktop.sections['Desktop Entry'].Exec, '/usr/share/code/code --ozone-platform=wayland %F');
    assert.equal(loadState(sb.storageDir).active, false);

    // 5. User creates their own custom ~/.local/share/applications/com.microsoft.VSCode.desktop between seasons
    // Applying and reverting must preserve their custom file and never delete it!
    fs.writeFileSync(
      overridePath,
      SAMPLE_SYSTEM_VSCODE_DESKTOP.replace('Exec=/usr/share/code/code %F', 'Exec=/usr/share/code/code --custom-flag %F'),
      'utf8'
    );
    syncForDate(sb.storageDir, parseIsoDate('2027-12-01'), 'auto', {
      platform: 'linux',
      runtime: sb.runtime,
      linux: sb.linuxOpts(),
    });
    assert.equal(parseDesktopFile(fs.readFileSync(overridePath, 'utf8')).iconsBySection['Desktop Entry'], hicolor512);

    syncForDate(sb.storageDir, parseIsoDate('2027-12-26'), 'auto', {
      platform: 'linux',
      runtime: sb.runtime,
      linux: sb.linuxOpts(),
    });
    assert.equal(fs.existsSync(overridePath), true, 'pre-existing user .desktop must NOT be deleted on revert');
    const customRestored = fs.readFileSync(overridePath, 'utf8');
    assert.ok(customRestored.includes('--custom-flag'));
    assert.equal(parseDesktopFile(customRestored).iconsBySection['Desktop Entry'], 'vscode');
  } finally {
    sb.cleanup();
  }
});

test('Linux background schedule supports systemd-user primary and XDG autostart + crontab fallback', () => {
  const sb = createLinuxSandbox();
  try {
    ensureStorageSeeded(PROJECT_ROOT, sb.storageDir, sb.runtime, 'linux');

    // Case A: systemd --user available
    const calls = [];
    const systemdRunner = (cmd, args) => {
      calls.push([cmd, ...args]);
      return { ok: true, stdout: '', stderr: '' };
    };
    const resSystemd = installScheduledTask(sb.storageDir, {
      platform: 'linux',
      linux: sb.linuxOpts({ runCommand: systemdRunner }),
    });
    assert.equal(resSystemd.status, 'REGISTERED');
    assert.equal(resSystemd.mechanism, 'systemd-user');
    const unitDir = path.join(sb.xdgConfigHome, 'systemd', 'user');
    assert.equal(fs.existsSync(path.join(unitDir, 'vsc-christmas.service')), true);
    assert.equal(fs.existsSync(path.join(unitDir, 'vsc-christmas.timer')), true);
    assert.ok(calls.some((c) => c.join(' ') === 'systemctl --user enable --now vsc-christmas.timer'));

    const removedSystemd = uninstallScheduledTask({
      platform: 'linux',
      linux: sb.linuxOpts({ runCommand: systemdRunner }),
    });
    assert.equal(removedSystemd, 'REMOVED');
    assert.equal(fs.existsSync(path.join(unitDir, 'vsc-christmas.timer')), false);

    // Case B: systemd --user unavailable -> falls back cleanly to XDG autostart + crontab
    let fakeCrontab = '0 9 * * * /usr/local/bin/other-job\n';
    const fallbackRunner = (cmd, args, input) => {
      if (cmd === 'systemctl') {
        return { ok: false, stdout: '', stderr: 'Failed to connect to bus' };
      }
      if (cmd === 'crontab' && args[0] === '-l') {
        return { ok: true, stdout: fakeCrontab, stderr: '' };
      }
      if (cmd === 'crontab' && args[0] === '-') {
        fakeCrontab = input || '';
        return { ok: true, stdout: '', stderr: '' };
      }
      return { ok: true, stdout: '', stderr: '' };
    };

    const resFallback = installScheduledTask(sb.storageDir, {
      platform: 'linux',
      linux: sb.linuxOpts({ runCommand: fallbackRunner }),
    });
    assert.equal(resFallback.status, 'REGISTERED');
    assert.equal(resFallback.mechanism, 'xdg-autostart+crontab');
    const autostartFile = path.join(sb.xdgConfigHome, 'autostart', 'vsc-christmas-sync.desktop');
    assert.equal(fs.existsSync(autostartFile), true);
    assert.ok(fakeCrontab.includes('# vsc-christmas-icon-sync'));
    assert.ok(fakeCrontab.includes('/usr/local/bin/other-job'));

    const removedFallback = uninstallScheduledTask({
      platform: 'linux',
      linux: sb.linuxOpts({ runCommand: fallbackRunner }),
    });
    assert.equal(removedFallback, 'REMOVED');
    assert.equal(fs.existsSync(autostartFile), false);
    assert.equal(fakeCrontab.includes('# vsc-christmas-icon-sync'), false);
    assert.ok(fakeCrontab.includes('/usr/local/bin/other-job'), 'unrelated cron jobs must be preserved');
  } finally {
    sb.cleanup();
  }
});

test('discoverLinuxDesktopTargets isolates stable vs Insiders editions', () => {
  const sb = createLinuxSandbox();
  try {
    fs.writeFileSync(
      path.join(sb.sysAppsDir, 'code-insiders.desktop'),
      `[Desktop Entry]\nName=Visual Studio Code - Insiders\nExec=/usr/share/code-insiders/code-insiders %F\nIcon=vscode-insiders\nType=Application\nStartupWMClass=code-insiders\n`,
      'utf8'
    );
    const stableTargets = discoverLinuxDesktopTargets(sb.linuxOpts({ runtime: { edition: 'stable' } }));
    assert.deepEqual(
      stableTargets.map((t) => t.desktopId),
      ['com.microsoft.VSCode.desktop']
    );
    const insidersTargets = discoverLinuxDesktopTargets(sb.linuxOpts({ runtime: { edition: 'insiders' } }));
    assert.deepEqual(
      insidersTargets.map((t) => t.desktopId),
      ['code-insiders.desktop']
    );
  } finally {
    sb.cleanup();
  }
});

test('refreshLinuxDesktop broadcasts KDE KIconLoader D-Bus iconChanged signals and clears kcache', () => {
  const sb = createLinuxSandbox();
  try {
    const cacheDir = path.join(sb.homeDir, '.cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const kcache = path.join(cacheDir, 'icon-cache.kcache');
    fs.writeFileSync(kcache, 'stale-cache');

    const calls = [];
    refreshLinuxDesktop(
      sb.linuxOpts({
        skipCacheRefresh: false,
        runCommand: (cmd, args) => {
          calls.push([cmd, ...args]);
          return { ok: true, stdout: '', stderr: '' };
        },
      })
    );

    assert.equal(fs.existsSync(kcache), false, 'stale icon-cache.kcache should be removed');
    assert.ok(calls.some((c) => c[0] === 'kbuildsycoca6'));
    assert.ok(calls.some((c) => c[0] === 'gdbus' && c.includes('org.kde.KIconLoader.iconChanged') && c.includes('4')));
  } finally {
    sb.cleanup();
  }
});
