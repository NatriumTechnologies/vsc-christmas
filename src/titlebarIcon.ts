import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { appendLog, powershellSingleQuote, sha256File, tryCopyFile } from './storage';
import { RuntimeContext, TitlebarIconOutcome } from './types';

export interface TitlebarIconOptions {
  runtime?: RuntimeContext;
  extraVscodeRoots?: string[];
  platform?: NodeJS.Platform;
}

const RELATIVE_TITLEBAR_SVG_PATHS = [
  ['out', 'media', 'code-icon.svg'],
  ['out', 'vs', 'workbench', 'browser', 'media', 'code-icon.svg'],
  ['out', 'media', 'vscode-icon.svg'],
] as const;

export function findTitlebarIconPaths(opts?: TitlebarIconOptions): string[] {
  const appRoots: string[] = [];
  if (opts?.runtime?.appRoot) {
    appRoots.push(opts.runtime.appRoot);
  }
  if (opts?.runtime?.execPath) {
    const dir = path.dirname(opts.runtime.execPath);
    appRoots.push(path.join(dir, 'resources', 'app'));
  }
  for (const root of opts?.extraVscodeRoots || []) {
    if (!root) {
      continue;
    }
    appRoots.push(path.join(root, 'resources', 'app'));
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== 'resources') {
          appRoots.push(path.join(root, entry.name, 'resources', 'app'));
        }
      }
    } catch {
      // Skip unreadable root.
    }
  }

  const candidates: string[] = [];
  for (const appRoot of appRoots) {
    for (const rel of RELATIVE_TITLEBAR_SVG_PATHS) {
      candidates.push(path.join(appRoot, ...rel));
    }
  }

  const found: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const resolved = path.resolve(candidate);
    const key = (opts?.platform ?? process.platform) === 'win32' ? resolved.toLowerCase() : resolved;
    if (!seen.has(key) && fs.existsSync(resolved)) {
      seen.add(key);
      found.push(resolved);
    }
  }
  return found;
}

export function backupPathForTitlebarIcon(storageDir: string, iconPath: string): string {
  const hashId = crypto.createHash('sha256').update(path.resolve(iconPath).toLowerCase()).digest('hex').slice(0, 16);
  return path.join(storageDir, '.backups', 'media', `${hashId}-code-icon.svg`);
}

export function applyTitlebarIcon(storageDir: string, opts?: TitlebarIconOptions): TitlebarIconOutcome {
  const svgSrc = path.join(storageDir, 'assets', 'vsc_christmas.svg');
  if (!fs.existsSync(svgSrc)) {
    return { found: 0, changed: 0, skippedReadonly: 0, readonlyPaths: [] };
  }

  const targets = findTitlebarIconPaths(opts);
  const targetHash = sha256File(svgSrc);
  let changed = 0;
  let skippedReadonly = 0;
  const readonlyPaths: string[] = [];

  for (const destFile of targets) {
    const backupFile = backupPathForTitlebarIcon(storageDir, destFile);
    const currentHash = sha256File(destFile);
    if (!fs.existsSync(backupFile) && currentHash !== targetHash) {
      fs.mkdirSync(path.dirname(backupFile), { recursive: true });
      fs.copyFileSync(destFile, backupFile);
    }
    if (currentHash === targetHash) {
      continue;
    }
    if (tryCopyFile(svgSrc, destFile, storageDir)) {
      changed++;
    } else {
      skippedReadonly++;
      readonlyPaths.push(destFile);
    }
  }

  return { found: targets.length, changed, skippedReadonly, readonlyPaths };
}

export function revertTitlebarIcon(storageDir: string, opts?: TitlebarIconOptions): TitlebarIconOutcome {
  const targets = findTitlebarIconPaths(opts);
  let changed = 0;
  let skippedReadonly = 0;
  const readonlyPaths: string[] = [];

  for (const destFile of targets) {
    const backupFile = backupPathForTitlebarIcon(storageDir, destFile);
    if (!fs.existsSync(backupFile)) {
      continue;
    }
    const backupHash = sha256File(backupFile);
    if (fs.existsSync(destFile) && sha256File(destFile) === backupHash) {
      continue;
    }
    if (tryCopyFile(backupFile, destFile, storageDir)) {
      changed++;
    } else {
      skippedReadonly++;
      readonlyPaths.push(destFile);
    }
  }

  return { found: targets.length, changed, skippedReadonly, readonlyPaths };
}

/**
 * Explicitly invoked ONLY by user command to apply or revert a root/admin-owned
 * `out/media/code-icon.svg` and grant the current user write permission on that single
 * non-executable SVG file so future seasonal transitions & Dec 26 auto-reverts succeed
 * without further prompts.
 */
export function applyTitlebarIconElevated(
  storageDir: string,
  mode: 'christmas' | 'default',
  opts?: TitlebarIconOptions
): { updated: number; targets: string[] } {
  const platform = opts?.platform ?? process.platform;
  const targets = findTitlebarIconPaths(opts);
  if (targets.length === 0) {
    throw new Error('Could not locate Visual Studio Code out/media/code-icon.svg.');
  }

  const svgSrc = path.join(storageDir, 'assets', 'vsc_christmas.svg');
  if (mode === 'christmas' && !fs.existsSync(svgSrc)) {
    throw new Error(`Missing Christmas titlebar SVG asset at ${svgSrc}`);
  }

  const pairs: Array<{ src: string; dst: string }> = [];
  for (const dst of targets) {
    const backupFile = backupPathForTitlebarIcon(storageDir, dst);
    if (mode === 'christmas') {
      const targetHash = sha256File(svgSrc);
      const currentHash = sha256File(dst);
      if (!fs.existsSync(backupFile) && currentHash !== targetHash) {
        fs.mkdirSync(path.dirname(backupFile), { recursive: true });
        fs.copyFileSync(dst, backupFile);
      }
      pairs.push({ src: svgSrc, dst });
    } else if (fs.existsSync(backupFile)) {
      pairs.push({ src: backupFile, dst });
    }
  }

  if (pairs.length === 0) {
    return { updated: 0, targets };
  }

  if (platform === 'linux') {
    const uid = typeof process.getuid === 'function' ? String(process.getuid()) : '';
    const gid = typeof process.getgid === 'function' ? String(process.getgid()) : '';
    const script =
      'uid="$1"; gid="$2"; shift 2; ' +
      'while [ "$#" -ge 2 ]; do ' +
      '  cp "$1" "$2" && chmod 0644 "$2" && ' +
      '  if [ -n "$uid" ] && [ -n "$gid" ]; then chown "$uid:$gid" "$2"; fi; ' +
      '  shift 2; ' +
      'done';
    const args = ['/bin/sh', '-c', script, '_', uid, gid];
    for (const pair of pairs) {
      args.push(pair.src, pair.dst);
    }
    execFileSync('pkexec', args, { encoding: 'utf8', timeout: 60_000 });
    appendLog(storageDir, `titlebar-elevated-linux mode=${mode} count=${pairs.length}`);
    return { updated: pairs.length, targets: pairs.map((p) => p.dst) };
  }

  if (platform === 'win32') {
    const tmpScript = path.join(storageDir, 'runner', 'apply-titlebar-elevated.ps1');
    const lines = ["$ErrorActionPreference = 'Stop'"];
    for (const pair of pairs) {
      lines.push(`Copy-Item -LiteralPath ${powershellSingleQuote(pair.src)} -Destination ${powershellSingleQuote(pair.dst)} -Force`);
      lines.push(`& icacls ${powershellSingleQuote(pair.dst)} /grant "$($env:USERNAME):(M)" | Out-Null`);
    }
    fs.mkdirSync(path.dirname(tmpScript), { recursive: true });
    fs.writeFileSync(tmpScript, lines.join('\r\n') + '\r\n', 'utf8');

    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const runner = fs.existsSync(psExe) ? psExe : 'powershell.exe';
    execFileSync(
      runner,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `Start-Process -FilePath ${powershellSingleQuote(runner)} -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',${powershellSingleQuote(tmpScript)}) -Verb RunAs -Wait`,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 60_000 }
    );
    appendLog(storageDir, `titlebar-elevated-win32 mode=${mode} count=${pairs.length}`);
    return { updated: pairs.length, targets: pairs.map((p) => p.dst) };
  }

  throw new Error(`Elevated titlebar icon update is not supported on ${platform}.`);
}
