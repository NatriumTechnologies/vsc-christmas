# VSC Christmas

Automatically switches your Visual Studio Code application icon to a festive Christmas edition—wrapped in holiday lights, snow, a red bow, and a Santa hat—from the **day after US Thanksgiving** through **December 25**, then automatically restores the default VS Code icon starting **December 26**.

**Zero setup required.** Just install the extension and it syncs automatically on install, startup, restart, midnight rollover, and in the background—no need to open settings or manually sync anything.

## Supported Platforms

- **Windows (10 & 11)**
  - Updates writable Desktop (including OneDrive Desktop), Start Menu, Quick Launch, and pinned Taskbar `.lnk` shortcuts.
  - Updates Visual Studio Code `win32` Start Menu tile assets (`code_150x150.png`, `code_70x70.png`, `code.ico`) **and** the in-window top-left titlebar corner icon (`out/media/code-icon.svg`, with zero integrity warnings) automatically on User Installer builds.
  - Registers a **non-admin** background sync using `HKCU\...\Run` at logon plus a daily `00:05` user Scheduled Task so the icon still switches on days you do not open VS Code.
- **Linux (Wayland & X11 — KDE Plasma, GNOME, XFCE, Cinnamon, and more)**
  - Discovers Visual Studio Code `.desktop` launchers (`.deb`, `.rpm`, Arch/AUR, Snap, Flatpak, and Desktop shortcuts) and writes clean user-level overrides in `~/.local/share/applications/` plus `hicolor` PNG icons (`~/.local/share/icons/hicolor/`) without touching system files or requiring root.
  - Refreshes desktop caches (`update-desktop-database`, `gtk-update-icon-cache`, `kbuildsycoca6`/`kbuildsycoca5`, and KDE `KIconLoader` D-Bus signals).
  - Swaps user-writable `resources/linux/code.png` and the top-left titlebar corner icon (`out/media/code-icon.svg`) automatically on tarball installs, and offers a one-click **`VSC Christmas: Update Titlebar Corner Icon (Admin/Root)`** command for root-owned `.deb`/`.rpm` installs.
  - Registers a user-level background sync via `systemd --user` timer (`vsc-christmas.timer`), automatically falling back to XDG Autostart + user `crontab` on non-systemd distributions.

## Seeing the Icon Update Immediately

- **Taskbar / Dock**: Desktop shells (Windows Explorer, KDE Plasma Wayland, GNOME Wayland) cache the icon of already-running windows. After installing, **fully close and reopen VS Code** (not just *Reload Window*). On KDE Plasma 6, if a pinned taskbar icon stays cached, unpin and re-pin VS Code or restart Plasma (`kquitapp6 plasmashell && kstart plasmashell`).
- **Top-left titlebar corner icon**: On user-writable installs, fully quit (`Ctrl+Q`) and reopen VS Code to clear Electron's icon cache. On system-wide installs (Linux `.deb`/`.rpm` or Windows System Installer), click **Enable Corner Icon** (or run `VSC Christmas: Update Titlebar Corner Icon (Admin/Root)`) once, then fully quit and reopen VS Code—future switches and December 26 auto-revert will happen automatically with no further prompts.

## Highlights

- **Completely Automatic**: Activates and syncs immediately upon installation, every VS Code restart, local midnight, wake from sleep/hibernation, and whenever settings change (including across **VS Code Settings Sync**).
- **Works with Profiles & Remotes**: Declared as a UI extension (`extensionKind: ["ui"]`) so it always runs on your local desktop even when connected to WSL, Remote-SSH, or Dev Containers, and supports custom VS Code Profiles.
- **Zero External Dependencies**: Bundles its icon assets inside the extension and runs its background sync using VS Code's built-in Node runtime (`ELECTRON_RUN_AS_NODE=1`)—no separate Node.js installation required.
- **Safe Backups & Clean Uninstall**: Original icons and `.desktop` entries are backed up before any change and restored cleanly on December 26, on manual revert, or automatically when you uninstall the extension.

## Optional Commands

No commands are required for normal use, but you can override or inspect the icon at any time from the Command Palette (`Ctrl+Shift+P`):

- `VSC Christmas: Sync Icon Now` — Re-sync immediately and display current seasonal window status.
- `VSC Christmas: Show Seasonal Icon Status` — Open full diagnostic details in the `VSC Christmas` output channel.
- `VSC Christmas: Force Apply Christmas Icon` — Keep the Christmas icon active year-round.
- `VSC Christmas: Revert to Default Icon` — Keep the default VS Code icon active year-round.
- `VSC Christmas: Use Automatic Seasonal Schedule` — Return to automatic Thanksgiving-through-Christmas syncing.
- `VSC Christmas: Update Titlebar Corner Icon (Admin/Root)` — One-time elevated permission grant to also swap the top-left VS Code corner icon on system-wide installs.
- `VSC Christmas: Remove Background Schedule & Revert` — Remove the OS background sync and restore the default icon.

## Optional Settings

All settings work out of the box with sensible defaults:

| Setting | Default | Description |
| --- | --- | --- |
| `vscChristmas.mode` | `"auto"` | `"auto"` (seasonal window), `"forceOn"` (always Christmas), or `"forceOff"` (always default). |
| `vscChristmas.backgroundSchedule` | `true` | Keep the icon updated at OS login and daily at `00:05` even when VS Code is closed. |
| `vscChristmas.titlebarIcon` | `true` | Also switch the top-left VS Code titlebar corner icon (`out/media/code-icon.svg`). |

## Open Source & Contributing

VSC Christmas is open source under the [MIT License](LICENSE). Source code, issue tracking, and contributions are hosted on GitHub:

- Repository: [github.com/NatriumTechnologies/vsc-christmas](https://github.com/NatriumTechnologies/vsc-christmas)
- Issues & Bug Reports: [github.com/NatriumTechnologies/vsc-christmas/issues](https://github.com/NatriumTechnologies/vsc-christmas/issues)

See [CONTRIBUTING.md](CONTRIBUTING.md) for local build and test instructions.
