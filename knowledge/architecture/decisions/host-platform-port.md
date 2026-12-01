---
id: KB-ARCH-009
title: "ADR: Host Platform Port and OS Adapters"
domain: architecture
kind: adr
status: active
summary: All OS-native behavior sits behind one HostPlatform port in src/platform with darwin, linux and win32 adapters verified by a shared contract suite.
updated: 2026-12-01
code_refs:
  - src/platform
  - src/platform/support.ts
  - src/platform/pty.ts
  - src/platform/process.ts
  - src/platform/private-state.ts
  - native/posix/code60-pty.c
  - scripts/check-test-hygiene.mjs
related:
  - KB-ARCH-003
  - KB-ARCH-008
  - KB-ARCH-010
  - KB-ARCH-011
  - KB-GOV-002
tags:
  - adr
  - platform
  - windows
  - ports-and-adapters
---

# ADR: Host Platform Port and OS Adapters

Status: active, accepted 2026-12-01. Not yet implemented; see `KB-ARCH-008`.

## 1. Context and motivation

The earlier desktop attempt failed on real machines because OS-native concerns were mixed into cross-platform code. Tests passed on one OS and the product broke on another.

`src/platform` is the intended home for OS concerns, but as of 2026-12-01 they leak:

- `process.platform` is read in 9 non-test files outside `platform` (`application`, `management`, `gateway`, `core`, `automation`).
- About 45 non-test files outside `platform` contain POSIX idioms such as signal names, octal modes or service commands.
- `assertSupportedPlatform` in `src/platform/support.ts` refuses every host except macOS and Linux.
- `SEC-3.1.1` and `SEC-3.2.7` state their requirements as POSIX file modes.

Windows has no process groups, no `forkpty`, no file modes and different file-replacement rules. Without one seam, every one of those differences becomes a scattered conditional.

## 2. Decision

### 2.1 One port

`src/platform` exports a single `HostPlatform` interface. Every other module reaches the operating system only through it. The port covers:

- owned process trees: launch, identity, graceful stop, forced stop, exit proof
- private storage: create, verify and repair-refusal for owner-only files and directories
- guarded file replacement and the private-state writer lock
- pseudo-terminals
- the credential store
- per-user paths, path identity and path comparison
- executable and shell resolution, including command shims
- opening a URL or folder, and login-item registration

### 2.2 Three adapters

| Adapter | Process ownership | Terminals | Private storage | Credentials |
| --- | --- | --- | --- | --- |
| `darwin` | process groups, signals | `forkpty` helper | modes `0700`/`0600` | Keychain |
| `linux` | process groups, signals, procfs identity | `forkpty` helper | modes `0700`/`0600` | Secret Service |
| `win32` | Job Objects with kill-on-close | ConPTY helper | owner-only ACLs | Credential Manager |

Architecture (x64 or arm64) is not an adapter axis. It affects only which helper binaries and prebuilt dependencies a package carries.

### 2.3 Windows specifics the adapter owns

- File replacement meets sharing violations when a file is open; the adapter retries within a bounded deadline and never masks access denial.
- Paths are case-insensitive, may exceed 260 characters, and may pass through junctions; identity checks use volume and file IDs.
- Provider CLIs installed by npm are `.cmd` shims; the adapter resolves and launches them without `shell: true`.
- New private files name the current user as owner explicitly; the token's default owner can be an administrators group.

### 2.4 Native helpers

OS primitives that Node cannot reach stay in small standalone executables, as `code60-pty` is today. They are not Node addons, so they have no ABI coupling to Node or Electron. The Windows host helper removed on 2026-11-17 (`native/windows/code60-host.cpp`) is the starting point for the `win32` helper.

### 2.5 The ratchet

A static check forbids OS-specific constructs outside `src/platform`: `process.platform`, `os.platform()`, signal names, octal file modes and service-manager commands. It starts from a recorded baseline of today's violations and the baseline may only shrink, the same pattern as `npm run check:test-hygiene`.

### 2.6 The contract suite and the fake

- One adapter contract suite states what every adapter must do. It runs against each real adapter on its own OS.
- An in-memory fake adapter implements the same port and passes the same suite where behavior is observable.
- Modules above `platform` are tested against the fake and against the real Linux adapter. They need no macOS or Windows runner.

### 2.7 Order of work for Windows

The `win32` adapter passes the contract suite first. Next the backend runs headless on Windows with an ordinary browser. Only then is a Windows package built. A failure on a real machine then points at the adapter, not at the shell or the installer.

### 2.8 Scope reduction first

The CLI installer, payload pipeline and service registration are removed before the port is defined (`KB-ARCH-011`). The port therefore never includes installation ownership locks, removal receipts or `launchd`/`systemd` control.

## 3. Tradeoffs

### 3.1 Pros

- OS differences live in one module with one test suite per OS.
- The expensive OS runners execute only the contract suite, not the whole product (`KB-ARCH-010`).
- A new OS concern has an obvious home and a compile-time interface.
- The ratchet stops the leak from reopening.

### 3.2 Cons

- Moving about 50 files' worth of OS idioms behind the port is a large refactor with no user-visible result.
- A port can hide a real difference behind a common name; the contract suite has to be strict about observable behavior.
- The fake can drift from the real adapters unless it runs the same suite.
- `SECURITY.md` needs Windows wording for the stipulations that name POSIX modes, with tests (`CON-4.1.3`).

## 4. Verification and code boundaries

- The ratchet check runs in `npm run check` and fails on any new OS construct outside `src/platform`.
- The adapter contract suite is the L1 layer in `KB-ARCH-010` and runs on macOS, Windows and Linux.
- `TEST-*` standards in `KB-GOV-002` apply: contract tests assert real process, file and credential state, not mock call counts (`CON-5.1.2`).
- The writer-lock model in `architecture/tla/WriterLock.tla` is rechecked if the lock protocol changes for Windows.
- `assertSupportedPlatform` accepts `win32` only when the `win32` adapter passes the contract suite in CI.
