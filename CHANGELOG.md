# Changelog

All notable changes to **VSC Christmas** will be documented in this file.

## [1.0.4] - 2026-12-06

### Fixed
- Expanded titlebar corner icon swapping to cover all un-checksummed VS Code icon SVG paths (`out/media/code-icon.svg`, `out/vs/workbench/browser/media/code-icon.svg`, and `out/media/vscode-icon.svg`) and added both `href` and `xlink:href` SVG attributes.
- Clarified restart guidance after updating the corner icon (fully quit with `Ctrl+Q` and reopen VS Code so Electron's in-memory `vscode-file://` cache clears).
- Fixed Windows CI test compatibility for POSIX file mode assertions and upgraded GitHub Actions workflow to `actions/checkout@v5` and `actions/setup-node@v5`.

## [1.0.3] - 2026-12-06

### Added
- **Top-left titlebar corner icon support** (`out/media/code-icon.svg`, exempt from VS Code integrity checksums):
  - Automatically swaps and restores the in-window corner icon on user-writable installs (Windows User Installer, Linux tarballs).
  - Adds `vscChristmas.titlebarIcon` setting (default `true`) and one-click `VSC Christmas: Update Titlebar Corner Icon (Admin/Root)` command for system-wide Linux (`.deb`/`.rpm`) and Windows System Installer builds.
- Broadcasts KDE `org.kde.KIconLoader.iconChanged` D-Bus signals and clears stale `icon-cache.kcache` during Linux desktop cache refreshes.

## [1.0.2] - 2026-12-06

### Added
- **Full Linux desktop support** (Wayland & X11 across KDE Plasma, GNOME, XFCE, Cinnamon, etc.):
  - Non-destructive user `.desktop` overrides in `~/.local/share/applications/` and Desktop shortcut icon updates supporting `.deb`, `.rpm`, Arch, Snap, Flatpak, and tarball installations.
  - Bundled 512x512 PNG asset installed into XDG `hicolor` icon paths with automatic desktop cache refreshes (`update-desktop-database`, `gtk-update-icon-cache`, `kbuildsycoca6`/`kbuildsycoca5`).
  - User-level background scheduling via `systemd --user` timer (`vsc-christmas.timer`) with automatic XDG Autostart + `crontab` fallback on non-systemd setups.
- `VSC Christmas: Use Automatic Seasonal Schedule` command to return to automatic seasonal syncing in one click.
- `extensionKind: ["ui"]` so the extension always runs locally on the desktop when using WSL, Remote-SSH, or Dev Containers.
- Wake-from-sleep calendar rollover check (15-minute heartbeat + window focus check) in addition to the local midnight timer.
- Open-source repository setup (`CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, GitHub Actions CI for Linux & Windows, issue templates, and `package.json` repository metadata).
- Comprehensive automated tests covering seasonal date math, Linux/Windows icon sync, restarts, self-healing after VS Code updates, Settings Sync, offline CLI execution, and uninstall cleanup.

### Fixed
- **Fixed extension failing to activate/sync for real users**:
  - Removed false-negative uninstall detection that broke fresh installs and custom VS Code Profiles when root `extensions.json` did not list the extension.
  - Replaced admin-only Windows `-AtLogOn` Scheduled Task trigger (which failed with `Access is denied` for non-elevated users) with user-level `HKCU\...\Run` logon sync plus a non-admin daily `00:05` Scheduled Task, with a PowerShell fallback when VBScript is unavailable.
  - Fixed `findWin32AssetDirs` missing standard `<VSCode>/resources/app/resources/win32` installations and added runtime `appRoot`/`execPath` discovery.
  - Made PowerShell invocations immune to path quoting issues and stray stdout warnings, added per-shortcut `SHCNE_UPDATEITEM` shell notifications, and reported read-only system shortcuts cleanly.
  - Fixed background CLI (`cli.js sync`) ignoring saved `forceOn`/`forceOff` modes across reboots and fixed lowercase `globalStorage` path casing.
  - Serialized all sync operations asynchronously so startup, restarts, commands, and Settings Sync never block startup or race on `state.json`.
  - Persisted `backgroundSchedule: false` and `mode: "forceOff"` when running `Remove Background Schedule & Revert` so the revert survives VS Code restarts.

## [1.0.1] - 2026-11-27

- Initial Visual Studio Code Marketplace release with Windows shortcut and Start Menu tile seasonal icon switching.
