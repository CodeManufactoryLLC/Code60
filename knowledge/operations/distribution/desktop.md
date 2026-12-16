---
id: KB-OPS-014
title: Desktop Packages
domain: operations
kind: reference
status: active
summary: Build, run and smoke-test the unsigned Electron desktop package for macOS arm64, Linux x64 and arm64, and Windows x64 and arm64.
updated: 2026-12-15
code_refs:
  - scripts/package-desktop.mjs
  - scripts/test-desktop.mjs
  - scripts/test-shell.mjs
  - scripts/shell.mjs
  - src/shell
  - .github/workflows/desktop.yml
related:
  - KB-OPS-007
tags:
  - distribution
  - desktop
  - electron
  - packaging
---

# Desktop Packages

Code60's desktop app is an Electron shell around the same backend the Docker image runs. Packages are unsigned. Nothing here signs with a real identity, notarizes, or publishes; the packages from an accepted `desktop.yml` run are attached to a GitHub pre-release by hand, as unsigned previews.

## Run the shell from source

```sh
npm run shell
```

This builds, then starts Electron on the checkout. The backend runs on the Node.js that ran the command, never on Electron's. It uses your normal Code60 state; set `HOME` and the `XDG_*` variables to keep a trial separate.

`npm run test:shell` launches the same shell against an isolated home and checks that it supervises a backend, confines the window to it, keeps running when the window closes, and stops the backend on Quit.

## Build a package

A package is built on the operating system and architecture it is for. There is no cross-building. On Windows, building also needs Microsoft C++ Build Tools and a Windows SDK for the host helper; run the commands in Git Bash or another shell with `tar` available.

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run prepare:models
npm run package:payload
npm run package:desktop            # dmg and zip on macOS; AppImage and deb on Linux; installer on Windows
npm run package:desktop -- --dir   # unpacked app only, for a quick local check
npm run test:desktop
```

`package:desktop` reads `release/payloads/<os>-<arch>.json`, verifies and extracts that [payload](artifacts.md), downloads the pinned Node.js archive and verifies its SHA-256 (`SEC-1.6.10`), bundles the shell into one file, and writes to `release/desktop/<os>-<arch>/`.

## What is inside

| Path in the package's resources | Contents |
| --- | --- |
| `app.asar` | The bundled shell and its manifest. Nothing else. |
| `backend/` | The payload tree: compiled backend, interface bundle, production dependencies, embedding model. |
| `node/bin/node` | Node.js 24.22.0, the same release the Docker image uses (`node.exe` on Windows). |
| `icon.png` | The tray and window icon. |
| `icon.ico` | Windows only: the same icon at the sizes the tray, taskbar and installer ask for (`scripts/generate-icon.mjs`). |

Hardening fuses are applied to every package (`SEC-1.6.6`): the app cannot be run as Node.js, ignores `NODE_OPTIONS`, refuses debugger arguments, and loads code only from the integrity-checked archive. Cookie encryption is left off on purpose: the interface keeps its session in page storage (`SEC-1.1.4`), and turning it on makes macOS ask for keychain access.

macOS packages carry an ad-hoc signature only, so Apple Silicon will run them. Gatekeeper still treats them as unidentified until release signing exists. Windows packages are a per-user NSIS installer that never asks for administrator rights; they are unsigned, so SmartScreen warns before running them.

## Smoke test

`npm run test:desktop` launches the unpacked package against an isolated home and asserts observable state: a backend process separate from the app, running on the bundled Node.js from the packaged backend tree; the interface and its API answering on loopback; and both the app and the backend gone after a quit request (a second launch with `--quit`, on every operating system). On Windows CI it then runs the installer silently (`/S`) into a private folder, repeats the launch and quit on the installed app, uninstalls silently, and checks that the program is gone and the data under the profile is kept; locally that part runs only with `--install`, because it writes the per-user uninstall entry.

Because the debugger fuses are off, the test drives the package by process and address, not through a browser automation channel. On Linux it needs a display (`xvfb-run`) and passes `--no-sandbox`, because an unpacked build has no privileged sandbox helper. Windows has no polite signal for a windowed program, so there the test ends the app outright and checks that the backend's Job Object took the backend with it.

`.github/workflows/desktop.yml` runs build and smoke test for all five targets on native runners, on pushes to `main` and nightly. It is not a required check (layer L2). A run started by hand can name one `target`, and can set `journey` to `update` to skip packaging and the install journey and run only the update test; a narrowed run uploads less or nothing, so a release cannot be made from it.

## Updates

The app can update itself from GitHub Releases, under the rules of `SEC-4.4`. The decisions are in `src/shell/updater.ts`; packaging writes `update-policy.json` into the application archive with the feed, the Windows publisher and the Linux metadata key the package trusts.

- Nothing is downloaded or installed unless the user chooses **Check for updates…** in the Code60 menu, or runs `Code60 --update`. From the menu, the download and the restart are each confirmed.
- **Check for updates automatically**, beside it in the menu, is off by default. When the user turns it on, the app checks release metadata about two minutes after it starts and then once a day, one check at a time. A newer verified release is announced once, with a system notification and the menu entry **Download Code60 <version>…**; clicking either leads into the same confirmed download and install. A failed automatic check shows no dialog. The choice is kept in `preferences/shell-preferences.json` under Electron's per-user data folder, private to the user (format `SHELL_PREFERENCES_FORMAT`); the backend, the browser, the environment and the command line cannot set it. A build that cannot verify an update shows the setting disabled and never checks.
- A package is verified before it runs: by Authenticode publisher on Windows, by code signature on macOS, and on Linux by a SHA-512 listed in `update-<os>-<arch>.json`, whose Ed25519 signature (`.sig`, written by `scripts/update-manifest.mjs`) must verify against the key in the package.
- A build with nothing to verify against does not update itself and says so. That is every build today: the packages are unsigned, and no release key exists yet. `deb` installs are updated by installing a newer package.

Windows signing is built and tested with throwaway certificates. No release identity exists yet.

- `scripts/sign-windows.mjs` signs with the signer named by `CODE60_SIGN_MODE` (`none`, `store`, `pfx` or `trusted-signing`). Every setting is read from the environment, never from a command line.
- An installed Windows build updates only to a package whose valid signature names the same publisher as the running program.
- In L2 on Windows x64 (nightly and on dispatch), the update test makes two certificates for the run. An installed earlier release refuses an unsigned installer and one from the other publisher, then installs its own publisher's.
- `release-desktop.yml` is the release dry run. Given an accepted L2 run, it verifies the handed-over tree, signs it, builds the installer around it, checks every signature, and publishes nothing.

`npm run test:desktop:update` (Linux) builds an earlier and a current AppImage that trust a feed on `127.0.0.1` and a key made for the run. It checks that the earlier one refuses metadata signed by another key without downloading, refuses a package that differs from the signed checksum, and installs the genuine one and starts it. `desktop.yml` runs it for both Linux targets.

## Known limits

- Size and build time, measured on the CI runners on 2026-12-02. The payload ships only the packages the backend loads (`pruneToRuntime` in `scripts/distribution/policy.mjs`): the interface's libraries are already compiled into `dist/renderer`, and type declarations and source maps are dropped. On Windows x64 that took `node_modules` from about 96,000 files, for every production dependency, to the 240 packages the backend loads.

  | Target | Packages before | Packages after | L2 job before | L2 job after |
  | --- | --- | --- | --- | --- |
  | Windows x64 (installer) | 587 MB | 326 MB | 38 min | 24 min |
  | macOS arm64 (dmg and zip) | 1,253 MB | 708 MB | 36 min | 8 min |
  | Linux x64 (AppImage and deb) | 627 MB | 363 MB | 6 min | 3 min |
  | Linux arm64 (AppImage and deb) | 620 MB | 357 MB | 6 min | 3 min |

  What is left is mostly Electron itself, the bundled Node.js, the embedding model (162 MB) and the ONNX runtimes. On Windows, building the payload (12 minutes, most of it `npm ci`) and the silent install and uninstall (6 minutes) are the largest parts of the job.
- Linux packages are built on the CI runner's distribution, so the native PTY helper requires that distribution's C library version or newer.
- There is no native folder picker. Updates are built but switched off in practice until packages are signed (see Updates).
