const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ensureStorageSeeded, loadState } = require('../out/iconManager');
const { LINUX_ICON_NAME, parseDesktopFile } = require('../out/linuxIconManager');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function waitTicks(ms = 80) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createFakeVscodeEnv(initialSettings = {}) {
  const settings = {
    mode: 'auto',
    backgroundSchedule: true,
    ...initialSettings,
  };
  const commands = new Map();
  const configListeners = [];
  const windowStateListeners = [];
  const extensionListeners = [];
  const messages = [];
  const outputLines = [];

  const mockVscode = {
    ConfigurationTarget: { Global: 1 },
    env: {
      appRoot: '/fake/vscode/resources/app',
      appName: 'Visual Studio Code',
    },
    window: {
      createOutputChannel: () => ({
        appendLine: (line) => outputLines.push(line),
        clear: () => {},
        show: () => {},
        dispose: () => {},
      }),
      showInformationMessage: (msg) => messages.push({ level: 'info', msg }),
      showWarningMessage: (msg) => messages.push({ level: 'warn', msg }),
      showErrorMessage: (msg) => messages.push({ level: 'error', msg }),
      onDidChangeWindowState: (fn) => {
        windowStateListeners.push(fn);
        return { dispose: () => {} };
      },
    },
    commands: {
      registerCommand: (id, handler) => {
        commands.set(id, handler);
        return { dispose: () => commands.delete(id) };
      },
      executeCommand: async (id, ...args) => {
        const handler = commands.get(id);
        if (handler) {
          return handler(...args);
        }
      },
    },
    workspace: {
      getConfiguration: () => ({
        get: (key, fallback) => (key in settings ? settings[key] : fallback),
        update: async (key, value) => {
          settings[key] = value;
          for (const listener of configListeners) {
            listener({ affectsConfiguration: (section) => section === 'vscChristmas' });
          }
        },
      }),
      onDidChangeConfiguration: (fn) => {
        configListeners.push(fn);
        return { dispose: () => {} };
      },
    },
    extensions: {
      onDidChange: (fn) => {
        extensionListeners.push(fn);
        return { dispose: () => {} };
      },
    },
  };

  return {
    settings,
    commands,
    messages,
    outputLines,
    mockVscode,
    fireConfigChange() {
      for (const listener of configListeners) {
        listener({ affectsConfiguration: (section) => section === 'vscChristmas' });
      }
    },
    fireExtensionsChange() {
      for (const listener of extensionListeners) {
        listener();
      }
    },
  };
}

function loadExtensionWithMockVscode(mockVscode) {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'vscode') {
      return mockVscode;
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    const extPath = require.resolve('../out/extension');
    delete require.cache[extPath];
    return require('../out/extension');
  } finally {
    Module._load = originalLoad;
  }
}

test('Extension auto-syncs on fresh install, survives restarts, handles Settings Sync, and cleans up on uninstall', async () => {
  if (process.platform !== 'linux') {
    return;
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vsc-christmas-ext-'));
  const savedEnv = {
    HOME: process.env.HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_DATA_DIRS: process.env.XDG_DATA_DIRS,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    PATH: process.env.PATH,
  };

  try {
    const homeDir = path.join(root, 'home');
    const fakeBinDir = path.join(root, 'fake-bin');
    const xdgDataHome = path.join(homeDir, '.local', 'share');
    const xdgConfigHome = path.join(homeDir, '.config');
    const sysDataDir = path.join(root, 'usr-share');
    const extensionsRoot = path.join(homeDir, '.vscode', 'extensions');
    const installedExtDir = path.join(extensionsRoot, 'natriumtechnologies.vsc-christmas-1.0.2');
    const storageDir = path.join(xdgConfigHome, 'Code', 'User', 'globalStorage', 'natriumtechnologies.vsc-christmas');

    fs.mkdirSync(fakeBinDir, { recursive: true });
    for (const stub of ['systemctl', 'crontab', 'kbuildsycoca6', 'kbuildsycoca5', 'update-desktop-database', 'gtk-update-icon-cache', 'gdbus', 'dbus-send']) {
      fs.writeFileSync(path.join(fakeBinDir, stub), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    }
    process.env.PATH = `${fakeBinDir}:${process.env.PATH || ''}`;

    fs.mkdirSync(path.join(sysDataDir, 'applications'), { recursive: true });
    fs.mkdirSync(path.join(xdgDataHome, 'applications'), { recursive: true });
    fs.mkdirSync(path.join(installedExtDir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(installedExtDir, 'out'), { recursive: true });

    // Copy compiled assets + out into simulated installed extension folder
    for (const file of fs.readdirSync(path.join(PROJECT_ROOT, 'assets'))) {
      if (file === 'source.png') continue;
      fs.copyFileSync(path.join(PROJECT_ROOT, 'assets', file), path.join(installedExtDir, 'assets', file));
    }
    for (const file of fs.readdirSync(path.join(PROJECT_ROOT, 'out'))) {
      fs.copyFileSync(path.join(PROJECT_ROOT, 'out', file), path.join(installedExtDir, 'out', file));
    }

    fs.writeFileSync(
      path.join(sysDataDir, 'applications', 'com.microsoft.VSCode.desktop'),
      `[Desktop Entry]\nName=Visual Studio Code\nExec=/usr/share/code/code %F\nIcon=vscode\nType=Application\nStartupWMClass=com.microsoft.VSCode\n`,
      'utf8'
    );

    // Point XDG env vars to isolated sandbox (so real user desktop is completely untouched!)
    process.env.HOME = homeDir;
    process.env.XDG_DATA_HOME = xdgDataHome;
    process.env.XDG_DATA_DIRS = sysDataDir;
    process.env.XDG_CONFIG_HOME = xdgConfigHome;

    const overridePath = path.join(xdgDataHome, 'applications', 'com.microsoft.VSCode.desktop');
    const hicolor512 = path.join(xdgDataHome, 'icons', 'hicolor', '512x512', 'apps', `${LINUX_ICON_NAME}.png`);

    // 1. Fresh install activation (ZERO manual sync or settings required!)
    const fake1 = createFakeVscodeEnv({ mode: 'auto', backgroundSchedule: false });
    const ext1 = loadExtensionWithMockVscode(fake1.mockVscode);
    const subs1 = [];
    ext1.activate({
      extensionPath: installedExtDir,
      globalStorageUri: { fsPath: storageDir },
      subscriptions: subs1,
    });
    await waitTicks(150);

    // Today is in-season (or check state matches current date automatically)
    const stateAfterInstall = loadState(storageDir);
    assert.ok(stateAfterInstall.last_sync !== null, 'extension must auto-sync immediately on activation');
    assert.equal(stateAfterInstall.configMode, 'auto');

    // 2. Force Apply via command (tests command + no double-apply error)
    await fake1.commands.get('vscChristmas.forceApply')();
    await waitTicks(120);
    assert.equal(fs.existsSync(overridePath), true);
    assert.equal(parseDesktopFile(fs.readFileSync(overridePath, 'utf8')).iconsBySection['Desktop Entry'], hicolor512);
    assert.equal(loadState(storageDir).configMode, 'forceOn');

    // 3. Simulated VS Code RESTART (deactivate + fresh activate with persisted forceOn setting)
    ext1.deactivate();
    for (const s of subs1) s.dispose?.();

    // Delete override externally to prove restart automatically heals it!
    fs.unlinkSync(overridePath);
    assert.equal(fs.existsSync(overridePath), false);

    const fake2 = createFakeVscodeEnv({ mode: 'forceOn', backgroundSchedule: false });
    const ext2 = loadExtensionWithMockVscode(fake2.mockVscode);
    const subs2 = [];
    ext2.activate({
      extensionPath: installedExtDir,
      globalStorageUri: { fsPath: storageDir },
      subscriptions: subs2,
    });
    await waitTicks(150);

    assert.equal(fs.existsSync(overridePath), true, 'restart must automatically re-sync and heal missing override');
    assert.equal(parseDesktopFile(fs.readFileSync(overridePath, 'utf8')).iconsBySection['Desktop Entry'], hicolor512);

    // 4. Settings Sync simulation (remote settings change mode -> forceOff)
    fake2.settings.mode = 'forceOff';
    fake2.fireConfigChange();
    await waitTicks(150);

    assert.equal(fs.existsSync(overridePath), false, 'Settings Sync changing mode to forceOff must auto-revert');
    assert.equal(loadState(storageDir).active, false);
    assert.equal(loadState(storageDir).configMode, 'forceOff');

    // 5. Remove Background Schedule & Revert stays reverted across restart
    await fake2.commands.get('vscChristmas.uninstallTask')();
    await waitTicks(120);
    assert.equal(fake2.settings.backgroundSchedule, false);
    assert.equal(fake2.settings.mode, 'forceOff');
    assert.equal(fs.existsSync(overridePath), false);

    ext2.deactivate();
    for (const s of subs2) s.dispose?.();

    const fake3 = createFakeVscodeEnv({
      mode: fake2.settings.mode,
      backgroundSchedule: fake2.settings.backgroundSchedule,
    });
    const ext3 = loadExtensionWithMockVscode(fake3.mockVscode);
    const subs3 = [];
    ext3.activate({
      extensionPath: installedExtDir,
      globalStorageUri: { fsPath: storageDir },
      subscriptions: subs3,
    });
    await waitTicks(150);
    assert.equal(fs.existsSync(overridePath), false, 'reverted state must persist across restart');

    // 6. Force Apply again, then simulate Uninstall (.obsolete marked + extensions.onDidChange)
    await fake3.commands.get('vscChristmas.forceApply')();
    await waitTicks(120);
    assert.equal(fs.existsSync(overridePath), true);

    fs.writeFileSync(
      path.join(extensionsRoot, '.obsolete'),
      JSON.stringify({ 'natriumtechnologies.vsc-christmas-1.0.2': true }),
      'utf8'
    );
    fake3.fireExtensionsChange();
    await waitTicks(150);

    assert.equal(fs.existsSync(overridePath), false, 'uninstalling extension must auto-revert icon');
    assert.equal(loadState(storageDir).active, false);

    ext3.deactivate();
    for (const s of subs3) s.dispose?.();
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Standalone seeded runner/cli.js works offline with persisted mode and uninstall cleanup', () => {
  if (process.platform !== 'linux') {
    return;
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vsc-christmas-cli-'));
  try {
    const homeDir = path.join(root, 'home');
    const xdgDataHome = path.join(homeDir, '.local', 'share');
    const xdgConfigHome = path.join(homeDir, '.config');
    const sysDataDir = path.join(root, 'usr-share');
    const extensionsDir = path.join(homeDir, '.vscode', 'extensions');
    const extFolder = path.join(extensionsDir, 'natriumtechnologies.vsc-christmas-1.0.2');
    const storageDir = path.join(xdgConfigHome, 'Code', 'User', 'globalStorage', 'natriumtechnologies.vsc-christmas');

    fs.mkdirSync(path.join(sysDataDir, 'applications'), { recursive: true });
    fs.mkdirSync(path.join(xdgDataHome, 'applications'), { recursive: true });
    fs.mkdirSync(extFolder, { recursive: true });

    fs.writeFileSync(
      path.join(sysDataDir, 'applications', 'com.microsoft.VSCode.desktop'),
      `[Desktop Entry]\nName=Visual Studio Code\nExec=/usr/share/code/code %F\nIcon=vscode\nType=Application\nStartupWMClass=com.microsoft.VSCode\n`,
      'utf8'
    );

    // Seed storage from PROJECT_ROOT, then invoke the standalone runner/cli.js directly!
    ensureStorageSeeded(PROJECT_ROOT, storageDir, { execPath: process.execPath, edition: 'stable' }, 'linux');
    const runnerCli = path.join(storageDir, 'runner', 'cli.js');
    assert.equal(fs.existsSync(runnerCli), true);

    const fakeBinDir = path.join(root, 'fake-bin');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    for (const stub of ['systemctl', 'crontab', 'kbuildsycoca6', 'kbuildsycoca5', 'update-desktop-database', 'gtk-update-icon-cache', 'gdbus', 'dbus-send']) {
      fs.writeFileSync(path.join(fakeBinDir, stub), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    }

    const cliEnv = {
      ...process.env,
      PATH: `${fakeBinDir}:${process.env.PATH || ''}`,
      ELECTRON_RUN_AS_NODE: '1',
      HOME: homeDir,
      XDG_DATA_HOME: xdgDataHome,
      XDG_DATA_DIRS: sysDataDir,
      XDG_CONFIG_HOME: xdgConfigHome,
    };

    const runCli = (args) =>
      JSON.parse(
        execFileSync(process.execPath, [runnerCli, ...args], {
          encoding: 'utf8',
          env: cliEnv,
        })
      );

    // 1. In-season CLI sync
    const resDec = runCli(['sync', '--storage', storageDir, '--extensions-dir', extensionsDir, '--date', '2026-12-06']);
    assert.equal(resDec.mode, 'christmas');
    const overridePath = path.join(xdgDataHome, 'applications', 'com.microsoft.VSCode.desktop');
    assert.equal(fs.existsSync(overridePath), true);

    // 2. Persist forceOn via --mode forceOn, then verify subsequent CLI sync out-of-season RESPECTS persisted forceOn!
    const resForce = runCli([
      'sync',
      '--storage',
      storageDir,
      '--extensions-dir',
      extensionsDir,
      '--date',
      '2026-07-04',
      '--mode',
      'forceOn',
    ]);
    assert.equal(resForce.mode, 'christmas');
    const resAfterReboot = runCli(['sync', '--storage', storageDir, '--extensions-dir', extensionsDir, '--date', '2026-07-05']);
    assert.equal(resAfterReboot.mode, 'christmas', 'background CLI sync must respect persisted forceOn across reboots');
    assert.equal(resAfterReboot.configMode, 'forceOn');

    // 3. Reset to auto out-of-season -> reverts cleanly
    const resAuto = runCli([
      'sync',
      '--storage',
      storageDir,
      '--extensions-dir',
      extensionsDir,
      '--date',
      '2026-12-26',
      '--mode',
      'auto',
    ]);
    assert.equal(resAuto.mode, 'default');
    assert.equal(fs.existsSync(overridePath), false);

    // 4. Re-apply in season, then simulate extension uninstalled -> CLI cleans up!
    runCli(['sync', '--storage', storageDir, '--extensions-dir', extensionsDir, '--date', '2026-12-10']);
    assert.equal(fs.existsSync(overridePath), true);

    fs.writeFileSync(
      path.join(extensionsDir, '.obsolete'),
      JSON.stringify({ 'natriumtechnologies.vsc-christmas-1.0.2': true }),
      'utf8'
    );
    const resCleanup = runCli(['sync', '--storage', storageDir, '--extensions-dir', extensionsDir, '--date', '2026-12-11']);
    assert.equal(resCleanup.mode, 'uninstalled-cleanup');
    assert.equal(fs.existsSync(overridePath), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
