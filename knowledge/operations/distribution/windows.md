---
id: KB-OPS-015
title: Code60 on Windows
domain: operations
kind: runbook
status: active
summary: Install, start, stop, update and uninstall Code60 on Windows 10 or 11 from the unsigned per-user installer or from source, and where its data lives.
updated: 2026-12-02
code_refs:
  - scripts/package-desktop.mjs
  - scripts/test-desktop.mjs
  - src/platform/code60-paths.ts
  - src/shell/runtime.ts
  - .github/workflows/desktop.yml
related:
  - KB-OPS-014
  - KB-ARCH-009
  - KB-ARCH-011
tags:
  - distribution
  - windows
  - desktop
  - runbook
---

# Code60 on Windows

Code60 runs on Windows 10 and 11, x64 and arm64. Nothing has been released for Windows yet: there is no signed installer and no automatic update. Today there are two ways to run it, both for people willing to use a build candidate: the unsigned installer that CI builds, or a source checkout. Support tiers are in [COMPATIBILITY.md](../../../COMPATIBILITY.md).

## 1. What you need

- Windows 10 or 11, x64 or arm64.
- [Git for Windows](https://git-scm.com/download/win) on your `PATH`. Code60 creates a Git worktree per task.
- At least one agent provider. Code60 installs Claude Code, GitHub Copilot CLI, Factory Droid, OpenCode and Codex for you on Windows. Antigravity and Kiro are not installed by Code60 on Windows: install them yourself and Code60 uses the copy on your `PATH`.

## 2. Install from the unsigned installer

1. Open the latest successful run of the [desktop workflow](../../../.github/workflows/desktop.yml) on `main` in GitHub Actions and download the artifact `desktop-win32-x64` (or `desktop-win32-arm64`). You must be signed in to GitHub. Artifacts are kept for seven days.
2. Unzip it and run `Code60-<version>-win-<arch>.exe`.
3. **SmartScreen warning.** The installer is not signed, so Windows shows "Windows protected your PC". Choose **More info**, then **Run anyway**. Do this only for a file you downloaded yourself from this repository's workflow run; a signed release will remove the warning.
4. The installer needs no administrator rights. It installs for your account only, under `%LOCALAPPDATA%\Programs`, and adds a Start menu entry.

Start Code60 from the Start menu. It shows a window and a tray icon, and runs its own backend on a bundled Node.js; you do not need Node.js installed.

## 3. Start, stop and start at login

- Closing the window keeps Code60 and your agents running. Open it again from the tray icon or the Start menu.
- **Quit Code60** in the tray menu stops the backend, then the app. Quitting can take up to about 20 seconds while the backend finishes.
- From a script, `Code60.exe --quit` asks the running Code60 to quit the same way. Do not end the process from Task Manager unless it is stuck: that skips the backend's own shutdown.
- **Start at login** in the tray menu is off until you turn it on.

## 4. Where your data lives

| Folder | Contents |
| --- | --- |
| `%APPDATA%\code60` | Your settings. |
| `%LOCALAPPDATA%\code60` | State, databases, logs and the providers Code60 installed. |
| `<repository>.worktrees` beside each repository | The worktrees Code60 created for tasks. |

These folders are private to your Windows account. Code60 refuses to use them if another account can write to them. API keys you choose to keep are stored in Windows Credential Manager.

## 5. Update

An unsigned build cannot verify an update, so it does not update itself (`KB-OPS-014`). Until a signed release exists, quit Code60, download a newer installer as in section 2 and run it. It replaces the program and keeps your data.

## 6. Uninstall

1. Quit Code60.
2. Open **Settings → Apps → Installed apps**, find **Code60** and choose **Uninstall**. No administrator rights are needed.

Uninstalling removes the program only. Your data stays, so a later install picks up where you left off. To remove the data as well, delete the two `code60` folders in section 4 after uninstalling. Entries in Credential Manager whose names start with `code60` can be removed there.

## 7. Run from source

For contributors. You need Node.js `>=24.22.0 <25`, npm, Git, and Microsoft C++ Build Tools with a Windows SDK (10.0.17763 or later) to build the host helper.

```powershell
npm ci
npm run prepare:models
npm run dev
```

`npm run build` then `npm start` runs the built backend; `npm run shell` runs the desktop app from source. See [desktop packages](desktop.md) to build the installer yourself.

## 8. Known limits

- **Unsigned.** SmartScreen warns on every new build until signing exists.
- **Long paths.** Code60 turns on Git's long-path support for the repositories it creates worktrees in. Programs cannot be started in a folder whose path is longer than 260 characters, so keep repositories near the root of a drive if a tool fails to start.
- **Line endings.** Code60 changes no line-ending setting; each repository's own `.gitattributes` decides.
- **Speed.** Checks that keep storage private cost more on Windows than on macOS or Linux, so some actions take noticeably longer.
- **Symbolic links.** Creating them needs Developer Mode or administrator rights on Windows; Code60 itself does not need them.
