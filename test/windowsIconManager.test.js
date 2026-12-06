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
  extractMarkedJson,
  findVscodeDirs,
  findWin32AssetDirs,
} = require('../out/windowsIconManager');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function createWindowsSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vsc-christmas-win-'));
  const storageDir = path.join(root, 'storage');

  // Simulate BOTH standard (<root>/resources/app/resources/win32) AND versioned (<root>/<hash>/resources/app/resources/win32) layouts!
  const stdRoot = path.join(root, 'LocalAppData', 'Programs', 'Microsoft VS Code');
  const stdWin32 = path.join(stdRoot, 'resources', 'app', 'resources', 'win32');
  const verWin32 = path.join(stdRoot, 'abc123def', 'resources', 'app', 'resources', 'win32');
  const stdTitlebarSvg = path.join(stdRoot, 'resources', 'app', 'out', 'media', 'code-icon.svg');

  fs.mkdirSync(stdWin32, { recursive: true });
  fs.mkdirSync(verWin32, { recursive: true });
  fs.mkdirSync(path.dirname(stdTitlebarSvg), { recursive: true });
  fs.writeFileSync(path.join(stdRoot, 'Code.exe'), 'fake-code-exe');
  fs.writeFileSync(path.join(stdRoot, 'Code.VisualElementsManifest.xml'), '<Application/>');
  fs.writeFileSync(stdTitlebarSvg, '<svg>orig-win-titlebar</svg>', 'utf8');

  for (const dir of [stdWin32, verWin32]) {
    fs.writeFileSync(path.join(dir, 'code.ico'), 'orig-ico');
    fs.writeFileSync(path.join(dir, 'code_150x150.png'), 'orig-150');
    fs.writeFileSync(path.join(dir, 'code_70x70.png'), 'orig-70');
  }

  // Simulated shortcuts state (one writable taskbar shortcut + one read-only ProgramData shortcut)
  const shortcutState = [
    {
      path: 'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar\\Visual Studio Code.lnk',
      target: path.join(stdRoot, 'Code.exe'),
      icon: `${path.join(stdRoot, 'Code.exe')},0`,
      readOnly: false,
    },
    {
      path: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Visual Studio Code\\Visual Studio Code.lnk',
      target: path.join(stdRoot, 'Code.exe'),
      icon: `${path.join(stdRoot, 'Code.exe')},0`,
      readOnly: true,
    },
  ];

  const shellNotifyCalls = [];
  const psCalls = [];

  const mockPowershell = (script, extraEnv = {}) => {
    psCalls.push({ script, extraEnv });

    if (script.includes('Get-ChildItem') && script.includes('*.lnk')) {
      const payload = shortcutState.map(({ path: p, target, icon }) => ({ path: p, target, icon }));
      // Deliberately inject warning noise before JSON to prove delimiter parsing is immune
      return `WARNING: noisy profile message\n<<<VSC_JSON_START>>>\n${JSON.stringify(payload)}\n<<<VSC_JSON_END>>>`;
    }

    if (script.includes('$env:VSC_ICON_UPDATES')) {
      const updates = JSON.parse(extraEnv.VSC_ICON_UPDATES || '[]');
      let changed = 0;
      let skippedReadOnly = 0;
      const changedPaths = [];
      for (const u of updates) {
        const sc = shortcutState.find((s) => s.path.toLowerCase() === u.path.toLowerCase());
        if (!sc) continue;
        if (sc.readOnly) {
          skippedReadOnly++;
        } else if (sc.icon !== u.icon) {
          sc.icon = u.icon;
          changed++;
          changedPaths.push(sc.path);
        }
      }
      return `<<<VSC_JSON_START>>>\n${JSON.stringify({ changed, skippedReadOnly, changedPaths })}\n<<<VSC_JSON_END>>>`;
    }

    if (script.includes('VscShellNotify')) {
      shellNotifyCalls.push(JSON.parse(extraEnv.VSC_CHANGED_PATHS || '[]'));
      return '';
    }

    if (script.includes('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run') && script.includes('Set-ItemProperty')) {
      return `<<<VSC_JSON_START>>>\n${JSON.stringify({ taskRegistered: true, taskWarning: '' })}\n<<<VSC_JSON_END>>>`;
    }

    if (script.includes('Remove-ItemProperty')) {
      return 'REMOVED';
    }

    return '';
  };

  const env = {
    LOCALAPPDATA: path.join(root, 'LocalAppData'),
    SystemRoot: 'C:\\Windows',
  };

  const runtime = {
    execPath: path.join(stdRoot, 'Code.exe'),
    appRoot: path.join(stdRoot, 'resources', 'app'),
    appName: 'Visual Studio Code',
    edition: 'stable',
  };

  return {
    root,
    storageDir,
    stdRoot,
    stdWin32,
    verWin32,
    stdTitlebarSvg,
    shortcutState,
    shellNotifyCalls,
    psCalls,
    env,
    runtime,
    mockPowershell,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('extractMarkedJson ignores stray PowerShell stdout warnings', () => {
  const parsed = extractMarkedJson('WARNING: module reload\n<<<VSC_JSON_START>>>\n{"ok":true}\n<<<VSC_JSON_END>>>\ntrailing');
  assert.deepEqual(parsed, { ok: true });
});

test('Windows discovery finds standard, versioned, and custom runtime win32 asset dirs', () => {
  const sb = createWindowsSandbox();
  try {
    const dirs = findVscodeDirs(sb.runtime, sb.env);
    assert.equal(dirs.length, 1);
    const win32Dirs = findWin32AssetDirs(dirs, sb.runtime);
    const resolvedDirs = win32Dirs.map((d) => path.resolve(d.win32Dir));
    assert.ok(resolvedDirs.includes(path.resolve(sb.stdWin32)), 'must find standard resources/app/resources/win32');
    assert.ok(resolvedDirs.includes(path.resolve(sb.verWin32)), 'must find versioned <hash>/resources/app/resources/win32');
  } finally {
    sb.cleanup();
  }
});

test('Windows sync applies, handles read-only shortcuts, self-heals on restart, and reverts cleanly', () => {
  const sb = createWindowsSandbox();
  try {
    ensureStorageSeeded(PROJECT_ROOT, sb.storageDir, sb.runtime, 'win32');
    assert.equal(fs.existsSync(path.join(sb.storageDir, 'runner', 'run-sync.vbs')), true);
    assert.equal(fs.existsSync(path.join(sb.storageDir, 'runner', 'run-sync.ps1')), true);

    const winOpts = {
      env: sb.env,
      runtime: sb.runtime,
      runPowershell: sb.mockPowershell,
    };

    // 1. In-season apply
    const res1 = syncForDate(sb.storageDir, parseIsoDate('2026-12-06'), 'auto', {
      platform: 'win32',
      runtime: sb.runtime,
      windows: winOpts,
    });
    assert.equal(res1.mode, 'christmas');
    assert.equal(res1.shortcuts_found, 2);
    assert.equal(res1.shortcuts_changed, 1);
    assert.equal(res1.shortcuts_skipped_readonly, 1);
    assert.equal(res1.win32_changed, 6); // 3 files x 2 win32 dirs (standard + versioned)
    assert.equal(res1.titlebar_changed, 1);
    assert.ok(fs.readFileSync(sb.stdTitlebarSvg, 'utf8').includes('data:image/png;base64,'));
    assert.ok(sb.shortcutState[0].icon.endsWith('vsc_christmas.ico,0'));
    assert.equal(sb.shellNotifyCalls.length, 1);
    assert.deepEqual(sb.shellNotifyCalls[0], [sb.shortcutState[0].path]);

    // 2. Restart in season -> idempotent (0 changes)
    const res2 = syncForDate(sb.storageDir, parseIsoDate('2026-12-07'), 'auto', {
      platform: 'win32',
      runtime: sb.runtime,
      windows: winOpts,
    });
    assert.equal(res2.shortcuts_changed, 0);
    assert.equal(res2.win32_changed, 0);

    // 3. Simulate VS Code auto-update resetting code.ico and the taskbar shortcut -> restart self-heals!
    fs.writeFileSync(path.join(sb.stdWin32, 'code.ico'), 'new-vscode-default-ico');
    sb.shortcutState[0].icon = `${path.join(sb.stdRoot, 'Code.exe')},0`;
    const resHealed = syncForDate(sb.storageDir, parseIsoDate('2026-12-08'), 'auto', {
      platform: 'win32',
      runtime: sb.runtime,
      windows: winOpts,
    });
    assert.equal(resHealed.shortcuts_changed, 1);
    assert.equal(resHealed.win32_changed, 1);
    assert.ok(sb.shortcutState[0].icon.endsWith('vsc_christmas.ico,0'));

    // 4. Out-of-season revert restores exact originals
    const resRevert = syncForDate(sb.storageDir, parseIsoDate('2026-12-26'), 'auto', {
      platform: 'win32',
      runtime: sb.runtime,
      windows: winOpts,
    });
    assert.equal(resRevert.mode, 'default');
    assert.equal(resRevert.shortcuts_changed, 1);
    assert.equal(resRevert.win32_changed, 6);
    assert.equal(sb.shortcutState[0].icon, `${path.join(sb.stdRoot, 'Code.exe')},0`);
    assert.equal(fs.readFileSync(path.join(sb.stdWin32, 'code.ico'), 'utf8'), 'orig-ico');
    assert.equal(fs.readFileSync(sb.stdTitlebarSvg, 'utf8'), '<svg>orig-win-titlebar</svg>');
    assert.equal(resRevert.titlebar_changed, 1);
    assert.equal(loadState(sb.storageDir).active, false);
  } finally {
    sb.cleanup();
  }
});

test('Windows schedule avoids admin-only -AtLogOn, supports non-VBScript fallback, and tolerates GPO Task Scheduler blocks', () => {
  const sb = createWindowsSandbox();
  try {
    ensureStorageSeeded(PROJECT_ROOT, sb.storageDir, sb.runtime, 'win32');

    let capturedScript = '';
    let capturedEnv = {};
    const gpoBlockedPs = (script, extraEnv = {}) => {
      capturedScript = script;
      capturedEnv = extraEnv;
      return `<<<VSC_JSON_START>>>\n${JSON.stringify({ taskRegistered: false, taskWarning: 'Blocked by GPO' })}\n<<<VSC_JSON_END>>>`;
    };

    const res = installScheduledTask(sb.storageDir, {
      platform: 'win32',
      windows: {
        env: sb.env,
        runPowershell: gpoBlockedPs,
        wscriptExists: false, // Simulate Windows 11 with VBScript disabled
      },
    });

    assert.equal(res.status, 'REGISTERED');
    assert.equal(res.mechanism, 'hkcu-run(ps1)');
    assert.equal(res.warning, 'Blocked by GPO');
    assert.equal(capturedScript.includes('-AtLogOn'), false, 'must NOT use admin-only -AtLogOn trigger');
    assert.ok(capturedEnv.VSC_EXEC_ARGS.includes('run-sync.ps1'));

    const uninstallRes = uninstallScheduledTask({
      platform: 'win32',
      windows: {
        env: sb.env,
        runPowershell: sb.mockPowershell,
      },
    });
    assert.equal(uninstallRes, 'REMOVED');
  } finally {
    sb.cleanup();
  }
});
