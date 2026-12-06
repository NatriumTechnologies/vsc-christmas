# VSC Christmas

Automatically switches your Visual Studio Code application icon to a festive Christmas edition—wrapped in holiday lights, snow, a red bow, and a Santa hat—from the **day after US Thanksgiving** through **December 25**, then automatically restores the default VS Code icon starting **December 26**.

**Zero setup required.** Just install the extension and it syncs automatically on install, startup, restart, midnight rollover, and in the background—no need to open settings or manually sync anything.

## Supported Platforms

- **Windows (10 & 11)**
  - Updates writable Desktop (including OneDrive Desktop), Start Menu, Quick Launch, and pinned Taskbar `.lnk` shortcuts.
  - Updates Visual Studio Code `win32` Start Menu tile assets (`code_150x150.png`, `code_70x70.png`, `code.ico`) for both standard and versioned installs, while backing up exact originals in VS Code's global storage.
  - Registers a **non-admin** background sync using `HKCU\...\Run` at logon plus a daily `00:05` user Scheduled Task so the icon still switches on days you do not open VS Code.
- **Linux (Wayland & X11 — KDE Plasma, GNOME, XFCE, Cinnamon, and more)**
  - Discovers Visual Studio Code `.desktop` launchers (`.deb`, `.rpm`, Arch/AUR, Snap, Flatpak, and Desktop shortcuts) and writes clean user-level overrides in `~/.local/share/applications/` plus `hicolor` PNG icons (`~/.local/share/icons/hicolor/`) without touching system files or requiring root.
  - Swaps user-writable `resources/linux/code.png` for tarball installs and refreshes desktop caches (`update-desktop-database`, `gtk-update-icon-cache`, `kbuildsycoca6`/`kbuildsycoca5`).
  - Registers a user-level background sync via `systemd --user` timer (`vsc-christmas.timer`), automatically falling back to XDG Autostart + user `crontab` on non-systemd distributions.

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
- `VSC Christmas: Remove Background Schedule & Revert` — Remove the OS background sync and restore the default icon.

## Optional Settings

All settings work out of the box with sensible defaults:

| Setting | Default | Description |
| --- | --- | --- |
| `vscChristmas.mode` | `"auto"` | `"auto"` (seasonal window), `"forceOn"` (always Christmas), or `"forceOff"` (always default). |
| `vscChristmas.backgroundSchedule` | `true` | Keep the icon updated at OS login and daily at `00:05` even when VS Code is closed. |

## Open Source & Contributing

VSC Christmas is open source under the [MIT License](LICENSE). Source code, issue tracking, and contributions are hosted on GitHub:

- Repository: [github.com/NatriumTechnologies/vsc-christmas](https://github.com/NatriumTechnologies/vsc-christmas)
- Issues & Bug Reports: [github.com/NatriumTechnologies/vsc-christmas/issues](https://github.com/NatriumTechnologies/vsc-christmas/issues)

See [CONTRIBUTING.md](CONTRIBUTING.md) for local build and test instructions.
