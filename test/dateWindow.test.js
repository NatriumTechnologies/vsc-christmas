const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  thanksgivingDate,
  seasonWindow,
  isInSeason,
  formatIsoDate,
  parseIsoDate,
  msUntilNextMidnight,
} = require('../out/dateWindow');
const { isExtensionInstalled, defaultStorageDir, defaultExtensionsDir } = require('../out/iconManager');

test('thanksgiving and seasonal window across multiple years', () => {
  assert.equal(formatIsoDate(thanksgivingDate(2024)), '2024-11-28');
  assert.equal(formatIsoDate(seasonWindow(2024).start), '2024-11-29');
  assert.equal(formatIsoDate(seasonWindow(2024).end), '2024-12-25');

  assert.equal(formatIsoDate(thanksgivingDate(2025)), '2025-11-27');
  assert.equal(formatIsoDate(seasonWindow(2025).start), '2025-11-28');

  assert.equal(formatIsoDate(thanksgivingDate(2026)), '2026-11-26');
  assert.equal(formatIsoDate(seasonWindow(2026).start), '2026-11-27');
  assert.equal(formatIsoDate(seasonWindow(2026).end), '2026-12-25');

  assert.equal(formatIsoDate(thanksgivingDate(2027)), '2027-11-25');
  assert.equal(formatIsoDate(seasonWindow(2027).start), '2027-11-26');
});

test('seasonal window boundaries including late Dec 25 and Dec 26', () => {
  assert.equal(isInSeason(parseIsoDate('2026-11-26')), false);
  assert.equal(isInSeason(parseIsoDate('2026-11-27')), true);
  assert.equal(isInSeason(parseIsoDate('2026-12-06')), true);
  assert.equal(isInSeason(new Date(2026, 11, 25, 23, 59, 59)), true);
  assert.equal(isInSeason(parseIsoDate('2026-12-26')), false);
  assert.equal(isInSeason(parseIsoDate('2026-01-01')), false);
});

test('msUntilNextMidnight targets 00:00:05 local next day', () => {
  const sample = new Date(2026, 10, 27, 23, 59, 0, 0);
  assert.equal(msUntilNextMidnight(sample), 65_000);
});

test('isExtensionInstalled handles fresh installs, custom profiles, upgrades, and uninstalls', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vsc-ext-check-'));
  try {
    // Fresh install before extensions.json exists or is flushed -> installed
    const v1Dir = path.join(tmpRoot, 'natriumtechnologies.vsc-christmas-1.0.2');
    fs.mkdirSync(v1Dir);
    assert.equal(isExtensionInstalled(tmpRoot), true);

    // Custom VS Code profile (root extensions.json is empty, folder is active) -> still installed!
    fs.writeFileSync(path.join(tmpRoot, 'extensions.json'), JSON.stringify([]));
    assert.equal(isExtensionInstalled(tmpRoot), true);

    // Uninstalled -> marked in .obsolete
    fs.writeFileSync(
      path.join(tmpRoot, '.obsolete'),
      JSON.stringify({ 'natriumtechnologies.vsc-christmas-1.0.2': true })
    );
    assert.equal(isExtensionInstalled(tmpRoot), false);

    // Upgraded to 1.0.3 while 1.0.2 stays in .obsolete -> installed
    fs.mkdirSync(path.join(tmpRoot, 'natriumtechnologies.vsc-christmas-1.0.3'));
    assert.equal(isExtensionInstalled(tmpRoot), true);

    // Transient corrupted .obsolete during VS Code write -> fail open (true)
    fs.writeFileSync(path.join(tmpRoot, '.obsolete'), '{not-valid-json');
    assert.equal(isExtensionInstalled(tmpRoot), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('defaultStorageDir and defaultExtensionsDir match VS Code conventions on Windows and Linux', () => {
  const linuxStorage = defaultStorageDir('linux', 'stable', { XDG_CONFIG_HOME: '/tmp/xdg-cfg' }, '/home/tester');
  assert.equal(linuxStorage, path.join('/tmp/xdg-cfg', 'Code', 'User', 'globalStorage', 'natriumtechnologies.vsc-christmas'));

  const winStorage = defaultStorageDir('win32', 'stable', { APPDATA: 'C:\\Users\\Test\\AppData\\Roaming' }, 'C:\\Users\\Test');
  assert.ok(winStorage.endsWith(path.join('Code', 'User', 'globalStorage', 'natriumtechnologies.vsc-christmas')));

  const insidersExt = defaultExtensionsDir('insiders', '/home/tester');
  assert.equal(insidersExt, path.join('/home/tester', '.vscode-insiders', 'extensions'));
});
