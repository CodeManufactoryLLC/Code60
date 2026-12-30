---
id: KB-OPS-025
title: Portable Server operations and recovery
domain: operations
kind: runbook
status: active
summary: Drain an installation, move encrypted data to fresh storage, upgrade the remote beta and recover a failed handover.
updated: 2026-12-29
code_refs:
  - docker/server/storage.mjs
  - docker/server/bundle.mjs
  - docker/server/inspect.mjs
  - docker/server/operations.sh
  - docker/server/launch
  - test/server-upgrade.mjs
  - test/server-private.e2e.ts
related:
  - KB-OPS-023
  - KB-OPS-024
  - KB-ARCH-006
tags:
  - server
  - deployment
  - recovery
---

# Portable Server operations and recovery

Use a private operator shell with Docker access. Follow [installation](server.md) to define `server_compose`, `server_access` and `operator_key`. For client certificates keep the [Caddy overlay](server-remote.md). Run `. docker/server/operations.sh` from the repository root. These functions work with either proxy. Run one administrative workflow at a time.

## Storage and status

The runtime locks the home and projects directories. The storage service uses the same pinned image without a network. It alone mounts the control volume writable. Keep Docker, recovery keys, transfer files and the private operator key away from application volumes and agent tools. Use local Linux filesystems with working advisory locks. Never share named volumes with other writers. A Docker administrator can bypass these protections.

| Command | When to use it |
|---|---|
| `server_storage validate` | Offline. Check the origin, mounts, identity, available space and existing records. An empty installation reports `uninitialised`. |
| `server_storage init install-1` | Once, on three new volumes. Creates the database and ownership markers. The public key fingerprint identifies the installation. |
| `server_compose exec -T code60 /usr/local/bin/code60-gateway health` | Live process check. A held installation can be healthy. |
| `server_access inspect`, `ready`, `settled` | Inspect the release, instance, database, hold, remaining work and OpenRouter environment key presence. Confirm provider access separately. |
| `server_access pair`, `devices`, `revoke --all` | [Manage browser access](server-remote.md#manage-access) through the private CLI. Never log pairing output. |

Version 1 JSON goes to stdout. Exit 0 means success, 3 means the requested condition is false, 75 means another writer holds a lock. Other failures exit nonzero. Docker may fail before a command starts. Capture stderr privately. Use unique opaque operation IDs of 1–80 letters, digits, underscores or hyphens. A retry of a recorded change returns its original outcome with `replayed`. Check current state separately. Pairing always issues a new one-use proof. Backup and restore use the bundle basename as their ID. Keep the transfer directory private and do not replace a file under an existing ID.

## Drain and export

Close terminals, resolve pending approvals for active workers and stop outside repository writers. Check free space for the complete archive. Use a fresh transfer directory on the Docker host accessible to container UID 1000. Use an independent random recovery key for each export. Store it separately, with a secure copy accessible to the owner.

```sh
umask 077
transfer_dir=$(mktemp -d)
recovery_key=$(mktemp)
openssl rand -hex 32 > "$recovery_key"
server_drain move-1 120
```

The hold blocks new edits, turns, campaign checks and scheduled starts. A timeout leaves it in effect. Read `remaining`. Continue waiting with the same drain ID or run `server_storage cancel cancel-1` to reopen the live instance. To interrupt work explicitly, use `server_compose stop` only after accepting possible lost work. Check external actions against Git and the provider before retrying anything. After a restart in maintenance, stop the service and use offline resume.

Successful drain stops both containers, checks the gateway exit code and returns an offline report. Repeat `server_storage report` if needed. Review projects, checkouts, campaigns, pending decisions, schedules, unresolved delivery IDs, release, image ID and exclusions. Record these with the backup. A pending or unknown delivery may already have happened externally. Check the remote commit or pull request first.

The bundle includes Code60 configuration, state and data under the standard home paths plus all of `/workspaces`, including hidden files, Git objects and unfinished changes. Recreate Git identity, SSH and provider logins, managed provider installations, GitHub and MCP authentication, proxy certificates and environment secrets. Browser grants, live sockets, host caches, other home files and control records stay behind. Inventory external remotes, LFS, tools and any custom services yourself. Move only trusted repositories and configuration. They and chat history can contain secrets or commands.

```sh
server_transfer backup snapshot-1 < "$recovery_key" &&
  server_transfer verify snapshot-1 < "$recovery_key"
```

The output is `$transfer_dir/snapshot-1.c60`. Format 1 uses [Node authenticated encryption](https://nodejs.org/docs/latest-v24.x/api/crypto.html#class-decipheriv) with AES-256-GCM. It holds up to 60 GiB of file contents and a 64 MiB manifest. Verification checks authentication before parsing, then checks logical roots, paths and SHA-256 file digests. External links, special files and unsupported formats fail closed. If storage is low, expand it and retry. Never initialise a replacement to repair a missing mount.

For a routine backup, keep the verified bundle and key separate. Run `server_storage resume resume-1`, then `server_compose up -d --wait --pull never` and `server_access ready`. For a move, leave the source stopped.

## Restore and hand over

1. Use a clean destination with three new named volumes, a new operator key, private HTTPS and the matching image. Recreate the shell functions for that destination. **Skip init and up.** Keep existing installations untouched. Set `transfer_dir` to the directory containing the transferred file and `recovery_key` to the separately delivered key file.
2. Run the commands below. Verification and capacity checks precede extraction. The new volumes are staging storage until checks finish. Only a complete restore writes the installation record. On failure quarantine the failed staging set, correct the fault and retry on three fresh volumes. Preserve the source and all prior backups.

```sh
server_transfer verify snapshot-1 < "$recovery_key" &&
  server_transfer restore snapshot-1 < "$recovery_key" &&
  server_storage validate &&
  server_compose up -d --wait --pull never
server_access inspect
server_access pair
```

3. Confirm maintenance in the paired browser and compare counts with the source. Inspect the restored project files privately with `server_compose exec -T code60 git -C /workspaces/shop worktree list` and check the expected branch, dirty files and pending actions. Restore Git access and configure the provider through the [headless setup](server.md#3-start-a-campaign-without-a-desktop). Set the environment key before recreating the held gateway. Interactive sign-ins must wait until activation. Check schedules and provider commands before enabling execution.
4. Stop the destination with `server_compose stop`. To abandon the move, keep the copy offline, resume the original with a new request ID and restart it. Discard the stale copy before any later move.
5. To commit, confirm the source is stopped and remove any external restart automation. **On the source** run `server_storage retire retire-1 --confirm-retirement`. This permanently fences that installation. For a lost host, independently establish that it cannot restart. A local lock cannot detect a separate host.
6. **On the destination** run `server_storage resume activate-1 --source-retired`, then `server_compose up -d --wait --pull never` and `server_access ready`. Reload old pages. Verify a campaign, its decision, the Git history and the next scheduled turn. Once this writer accepts work, reversing the move requires a new export.

## Upgrade the remote beta and recover a failed upgrade

The supported predecessor is the Server remote beta built from 1.0.0-alpha.28. Save the exact beta image ID as `beta_image`, its Compose files and private configuration. Stop new traffic, wait for work to finish, check external deliveries and run the beta's `server_compose down`. The old launcher has no volume lock or retirement check. Disable every path that could restart it.

With the new tooling, point the same Compose project at the portable image and create only its missing control volume. Retain the original public key. Never run init or start the portable image on beta volumes. Prepare a private transfer directory and key as above.

```sh
server_storage beta-report preflight "$beta_image"
server_transfer beta-backup before "$beta_image" < "$recovery_key" &&
  server_transfer verify before < "$recovery_key"
```

Use the restore procedure with ID `before` on new volumes. Confirm the previous writer is disabled manually. If migration fails, keep the failed installation stopped. To recover the beta, restore `before` again onto fresh volumes with a new key, validate, then confirm handover offline. Use the saved beta Compose files with the restored home and projects volumes, new operator key and exact saved beta image. Keep the portable service disabled. The beta ignores the control volume and starts automatic work immediately. Never run it on partially migrated data.

Run `npm run test:server` for both proxies and the isolated move. Run `npm run test:server:upgrade -- "$beta_image" "$portable_image"` with both local image IDs for the migration failure and rollback rehearsal. Repeat the move between independent hosts before releasing.
