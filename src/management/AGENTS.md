# Management

Own the narrow local `code60` CLI: `status`, `open`, `pairing`, `roots`, `usage` and `heartbeat`.
Depend on gateway, platform, core and contracts through indexes. Never expose agent execution
commands.

There is no installer, updater, uninstaller or service control here, and none may be added
(`SEC-1.2.7`, `SEC-4.4.2`, `KB-ARCH-011`). The desktop shell will own installation, updates and
supervision (`KB-ARCH-008`).

- `status` is read-only. It reports this runtime and whether a backend is running. It never
  initializes, repairs, pairs or starts anything.
- `open` asks a running backend for its address and opens it. It never starts or waits for a
  backend.
- Non-TTY `pairing` and `roots` changes require an explicit `--yes`; do not prompt indefinitely.
- Never place pairing codes or secrets in subprocess arguments or diagnostics.
