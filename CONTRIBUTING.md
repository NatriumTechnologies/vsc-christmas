# Contributing to VSC Christmas

Thank you for your interest in contributing to **VSC Christmas**!

## Prerequisites

- Node.js 20+ (or Visual Studio Code's bundled Electron runtime with `ELECTRON_RUN_AS_NODE=1`)
- npm (for installing dev dependencies and packaging `.vsix`)
- TypeScript (installed via `devDependencies`)

## Development Setup

```bash
git clone https://github.com/NatriumTechnologies/vsc-christmas.git
cd vsc-christmas
npm install
npm run compile
npm test
```

## Project Layout

- `src/dateWindow.ts` — Pure local-calendar date math (US Thanksgiving calculation and inclusive seasonal window).
- `src/types.ts` — Shared TypeScript interfaces for state, platform summaries, and scheduling.
- `src/storage.ts` — Atomic state persistence, asset/runner seeding, and install detection.
- `src/windowsIconManager.ts` — Windows `.lnk` shortcut updates, `win32` tile swaps, shell refresh, and non-admin scheduling.
- `src/linuxIconManager.ts` — Linux `.desktop` overrides, XDG `hicolor` icon management, cache refresh, and `systemd --user` / XDG autostart + cron scheduling.
- `src/iconManager.ts` — Cross-platform dispatcher.
- `src/cli.ts` — Standalone zero-dependency CLI executed by background schedules.
- `src/extension.ts` — VS Code extension lifecycle, automatic startup/restart sync, midnight/wake checks, commands, and uninstall cleanup.
- `test/` — Automated unit and lifecycle integration tests using `node:test`.

## Packaging a VSIX

```bash
npm run package
```

## Submitting Pull Requests

1. Fork the repository and create a feature or bugfix branch.
2. Add or update unit tests in `test/` for any behavior changes.
3. Ensure `npm run compile` and `npm test` pass cleanly without warnings or failures.
4. Keep changes focused and describe how you tested them in your pull request.
