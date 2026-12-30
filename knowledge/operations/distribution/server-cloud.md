---
id: KB-OPS-028
title: Rehearse Cloud provisioning and return to self-hosting
domain: operations
kind: runbook
status: active
summary: Provision one portable Server per dedicated VM, enroll a verified owner privately and move a campaign back to independent Compose.
updated: 2026-12-29
code_refs:
  - docker/server/cloud/operator.mjs
  - docker/server/cloud/host.mjs
  - docker/server/cloud/playwright.config.ts
  - docker/server/Caddyfile
  - test/server-cloud.e2e.ts
related:
  - KB-OPS-025
  - KB-ARCH-006
tags:
  - server
  - deployment
  - cloud
---

# Cloud compatibility rehearsal

This preview gives a trusted operator a CLI and a private enrollment endpoint. It runs the [portable Server](server-portable.md) image unchanged. Supply the VMs, owner verification, certificates and private connectivity yourself. Billing, VM creation, a customer portal, key rotation and a public Cloud service remain outside this preview.

## Prepare the hosts

1. Use a private operator workstation with this checkout, Node 24.22 or later in the 24 series, macOS or Linux and the Docker CLI. Use one durable local catalog for the fleet. Restrict the directory to its owner (0700), encrypt its disk and keep a protected backup. It contains private installation signing keys, host identities, immutable requests, transfer state and a bounded event history. Losing it can block administration. Never run a second copy against the same fleet.
2. Allocate a clean Linux VM with its own Docker engine and bounded data disk for each owner. Configure a stable, authenticated Docker context over SSH or a protected socket. Keep administration, credentials and metadata off the workload network. Never expose the Docker API on a public listener. Reserve space for the home, repositories, logs, encrypted transfer and temporary copies. Provisioning checks the capacity of the backing filesystems against `diskGiB`. The VM operator enforces the disk limit.
3. Load the same trusted Linux x64 release on each engine and the self-hosted destination. Pin the actual local ID reported by `docker --context owner-a image inspect --format '{{.Id}}' "$release"` after verifying the release digest. Also preload the exact Caddy image from [remote.yaml](../../../docker/server/remote.yaml). The operator never pulls a floating tag.
4. Verify the owner's identity externally. Issue a client certificate from a CA dedicated to that owner. Only the owner needs the client private key. Give the operator the public leaf, public CA, HTTPS certificate chain and matching server key. Use distinct keys for every role and installation. Caddy accepts valid clients of this dedicated CA. Enrollment also pins the specific owner leaf.
5. Route the exact HTTPS origin to the target VM's loopback port over a private tunnel that preserves TLS and Host. Keep the enrollment listener on the workstation behind a separate private path. Both use the same server certificate. Use a browser that trusts the server and presents the owner's client certificate.

The writer uses a read-only root, 2 CPUs, 2 GiB memory, 1024 processes and a 512 MiB temporary filesystem. It can reach its own HTTPS edge on an internal Docker bridge with an isolated gateway. It has no default outbound route. Use local Git and local agents for this rehearsal. Hosted providers and remote Git need a separately reviewed egress policy. The writer receives only home, projects and read-only control volumes. Caddy receives the TLS volume. The encrypted transfer volume is used by offline jobs.

## Provision

Create a private plan with absolute PEM paths. Replace the example image ID, host, context and paths. Use new opaque installation and request IDs starting with a lowercase letter and up to 40 lowercase letters, digits or dashes in total.

```json
{
  "version": 1,
  "id": "owner-a",
  "request": "create-a",
  "context": "owner-a",
  "origin": "https://owner-a.example.org:9443",
  "image": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "diskGiB": 32,
  "certificate": "/private/a/server.pem",
  "key": "/private/a/server.key",
  "clientCA": "/private/a/client-ca.pem",
  "ownerCertificate": "/private/a/owner.pem"
}
```

Run from the repository root. Keep the catalog and plan outside any repository or container mount.

```sh
umask 077
operator=docker/server/cloud/operator.mjs
fleet=/private/fleet
plan=/private/a/plan.json
node "$operator" provision "$fleet" "$plan"
node "$operator" status "$fleet" owner-a
```

`npm run --silent server:cloud --` also invokes this CLI. Successful commands return versioned JSON. Check the installation fingerprint in `instance`, image, release and readiness. A lost response or a busy catalog is safe to retry with the same plan and host. The catalog serializes transitions and binds one writer to an engine. A labeled reservation persists on that engine. A conflicting identity, missing storage on an active installation or changed engine requires inspection. Preserve the original storage and catalog. Never fix a failure by creating a second writer.

## Enroll a browser

Run `node "$operator" serve "$fleet" "$plan" 0` for this owner. It prints the assigned loopback port and public installation details. Forward the private listener to the owner over an authenticated tunnel. The owner sends the following request from a trusted terminal using the forwarded port and the verified instance fingerprint. Use TLS 1.3 and a new request ID for each attempt.

```sh
curl --fail --silent --show-error --cacert server-ca.pem \
  --cert owner.pem --key owner.key \
  --resolve "owner-a.example.org:$port:127.0.0.1" \
  -H 'Content-Type: application/json' \
  --data "{\"version\":1,\"request\":\"pair-a\",\"instance\":\"$instance\",\"origin\":\"https://owner-a.example.org:9443\"}" \
  "https://owner-a.example.org:$port/enroll"
```

Enter the returned code at the **Server origin** within 60 seconds. Never put the code in a URL, log, analytics event, saved transcript or support ticket. It works once. A lost reply burns the request ID. Stop the listener when finished. Server manages paired sessions and approval decisions locally during an operator outage. To revoke every paired device run `node "$operator" revoke "$fleet" owner-a`. Also stop enrollment and withdraw access to the private paths if a certificate is compromised.

## Return to self-hosting

1. Arrange a maintenance window and have the owner review the [portable bundle contents and exclusions](server-portable.md). Generate a separate recovery key in protected storage. Keep it apart from the encrypted bundle.

```sh
umask 077
openssl rand -hex 32 > "$recovery_key"
node "$operator" export "$fleet" owner-a move /private/out/move.c60 < "$recovery_key"
```

2. Wait for `exported`. Export drains work, checks a clean stop, verifies the encrypted bundle, compares the transferred bytes and reports SHA-256, inventory and exclusions. Keep the original file in place. Retry with the same ID, key and path after interruption. Use a separate confidential channel for the key.
3. Deliver a copy to an independent host. Compare its checksum. Follow [portable restore](server-portable.md) with transfer ID `move`, fresh volumes, a new operator key and new TLS identity. Verify the inventory in maintenance, then stop the destination. Keep both writers held until deciding which copy will continue.
4. To abandon the move, disable and discard the staged copy first. Run `node "$operator" cancel "$fleet" owner-a move` to return to the original writer. Use a fresh ID and file for a future move.
5. To complete the move, run `node "$operator" retire "$fleet" owner-a move --confirm-retirement` and confirm `retired`. Retirement is permanent. Only then run `server_storage resume takeover --source-retired` at the destination and start Compose. Pair again, reconnect external credentials and verify campaign history and unfinished changes. The new host needs no access to the operator.
6. Preserve retirement records. Retire the dedicated VM, encrypted transfer copies and keys according to the owner's retention agreement. The operator leaves them in place for explicit disposal.

If a decision is interrupted, read `status`. A `cancelling` or `retiring` installation has recorded the decision before changing the source. Repeat the same command with the same move ID. Keep the destination offline until you have positive confirmation of retirement.

## Verify a release

Run `npm run test:server:cloud` with Docker, Compose, OpenSSL and Playwright Chromium. This quick test uses disposable resources on a shared engine through `--rehearsal`. Never use that exception for customer workloads.

For the isolation gate, supply two empty disposable VM contexts with Docker bridge isolation, disks up to 32 GiB and automatic loopback port forwarding. Use a third engine as the current context. Preload identical Server and Caddy images on all three. The test checks distinct engine IDs and leaves VM disposal to you.

```sh
CODE60_TEST_CLOUD_CONTEXTS=owner-a,owner-b \
CODE60_TEST_SERVER_IMAGE="$release" npm run test:server:cloud
```

The test uses temporary certificates and controlled ACP agents. It exercises concurrent campaigns, access denials, network isolation, lost replies, operator outage, handover, retirement and cancellation. Repeat before pilot use with the target host policy.
