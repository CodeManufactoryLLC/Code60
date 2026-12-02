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
  - native/windows/code60-host.cpp
  - scripts/build-native.mjs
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

`src/platform` was the intended home for OS concerns, but before this decision they leaked: 164 OS-specific constructs sat in about 45 production files outside it (platform checks, signal names, octal file modes, user-identity calls and system paths).

Windows has no process groups, no `forkpty`, no file modes and different file-replacement rules. Without one seam, every one of those differences becomes a scattered conditional.

## 2. Decision

### 2.1 One port

`src/platform` exports a `HostPlatform` interface (`host.ts`) and `hostPlatform()`, which returns the adapter for the running OS. Every other module asks it instead of reading `process.platform`, naming a signal, or spelling a system path. As built, the port covers:

- identity: `os`, `arch`, `target`, a diagnostic name
- paths: a comparison key for path spellings, the null device
- shells and tools: default, terminal and script shells, tool directories, the search-path probe, the browser opener
- ownership: superuser check, file owner check, owner-only check, an others-can-write check, an open that refuses a final link and never waits on a FIFO
- storage: private directories, replacing a file, flushing a directory's entries
- processes: existence of a process or an agent's process group, polite and forced stops, command line, stop-request listeners

File modes are named constants and predicates in `modes.ts`. A host without POSIX modes ignores the constants and protects private data in its adapter.

The private-state lock, pseudo-terminals and the credential store are still POSIX implementations inside `src/platform` that other modules call directly. They become port members when the Windows adapter is written (section 2.7).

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

`npm run check:platform-seam` (part of `npm run check`) counts OS-specific constructs in production code outside `src/platform`: platform and architecture reads, signal names, octal file modes, user-identity and mode-changing calls, system paths and open flags, and service-manager commands. Counts are held to `test/platform-seam-baseline.json`, which may only shrink.

The baseline holds four signal names in two files and nothing else. Both files are standalone child entry points that stay free of the platform module's import closure: `src/commuter/index.ts` (the `commuter` module depends on no other module) and `src/agents/mcp-adapter.ts` (the provider-facing MCP adapter).

### 2.6 The contract suite and the fake

- `test/support/host-contract.ts` states what every adapter does. `test/host-platform.test.ts` runs it against the real adapter of the OS it runs on, and against the fake of each OS.
- `createFakeHost` takes every fixed property (shells, tool directories, path comparison) from the real adapter and simulates effects (process table, current user, stop requests) in memory, so it cannot drift on the fixed part and is held to the contract on the rest.
- Modules above `platform` are tested against the fake and against the real Linux adapter. They need no macOS or Windows runner.

### 2.7 Order of work for Windows

The `win32` adapter passes the contract suite first. Next the backend runs headless on Windows with an ordinary browser. Only then is a Windows package built. A failure on a real machine then points at the adapter, not at the shell or the installer.

State of that work:

- `host-win32.ts` implements the port with tools that ship with Windows, and the `platform` CI job runs the contract against it on a Windows runner.
- `hostPlatform()` still refuses Windows. `hostAdapterFor` returns the adapter for the contract suite and the fake only, and `runningAdapter()`, internal to `src/platform`, lets the module's own storage primitives use it.
- Ownership and owner-only checks take the object's path as well as its `lstat` entry. POSIX judges the entry; Windows asks the host helper (`native/windows/code60-host.cpp`) for the object's owner and access list, judging a link as itself. Owner-only there means every entry that grants access names the user or the system account.
- Opens without following go through `openNoFollow`, not open flags. POSIX adds `O_NOFOLLOW` and `O_NONBLOCK`; Windows refuses a link or junction before the open and checks the handle's identity against the entry afterwards. Every adapter refuses flags that could change a file before that check ends (`O_TRUNC`, `O_CREAT` without `O_EXCL`).
- Private directories come from `makePrivateDirectory`: mode `0700` on POSIX; on Windows the helper names the user as owner and sets a protected access list for the user and the system account, which files created inside inherit. `replaceFile` retries Windows sharing violations within a deadline and then reports the last error unchanged.
- Windows data folders default to `%APPDATA%` (configuration) and `%LOCALAPPDATA%` (state and data), under `code60`; an `XDG_*` variable still overrides.
- `othersCanWrite` asks whether someone besides the owner and the administrators can change an object or replace a directory's entries: the group and other write bits on POSIX; on Windows any applicable allow entry with change rights for another identity. Letting others only add entries to a directory, as a drive root does, does not count, like a POSIX sticky directory, and app-package identities (`S-1-15-*`) count as the user.
- Guarded configuration files and installation files use the port for ownership, privacy, others-can-write, no-follow opens, replacement and `syncDirectory`, which flushes on POSIX and does nothing on Windows, where Node cannot open a directory and NTFS journals the rename.
- The harness declares no gaps.
- Without a Job Object, a process group is the tree under its root and every stop is forced.
- The private-state lock and private JSON, PTYs and the credential store have no Windows implementation yet.

Windows becomes a supported host when the rest of `src/platform` runs on the Windows runner.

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
