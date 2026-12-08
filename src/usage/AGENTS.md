# Usage

`src/usage` owns usage accounting: the `UsageStore`, token estimates and usage reports. It moved out of `src/core` in Phase 8 of the execution kernel (`KB-ARCH-013`). Read [ARCHITECTURE.md](../../ARCHITECTURE.md) before changing it.

- Import only `contracts` and `platform`. `core` never imports this module; agents report usage through the `UsageSink` in `contracts`.
- Create the usage database and its directory as private to the user (`PRIVATE_FILE_MODE`, `PRIVATE_DIRECTORY_MODE`).
- Keep estimates labelled as estimates. Never present an estimated token count or cost as provider-reported.
- `openUsageStoreReadOnly` must not create or migrate the database.
