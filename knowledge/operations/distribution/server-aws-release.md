---
id: KB-OPS-027
title: Package and rehearse an AWS Server release
domain: operations
kind: runbook
status: active
summary: Generate immutable AWS launch artifacts, validate security, rehearse a disposable stack and verify the links before publication.
updated: 2026-12-30
code_refs:
  - docker/server/aws/release.mjs
  - src/renderer/aws-launch.ts
  - docker/server/aws/launch.html
  - docker/server/aws/security.guard
  - docker/server/aws/preflight.py
  - test/server-aws.mjs
  - scripts/release/verify-server-aws.mjs
related:
  - KB-OPS-026
  - KB-OPS-025
  - KB-ARCH-006
tags:
  - server
  - deployment
  - release
---

# Package and rehearse an AWS Server release

Read [Launch Code60 Server on EC2](server-aws.md) for price assumptions, required inputs, permissions and rollback. Use a separate test account and disposable delegated subdomain. Get approval for the budget, external invitation, cleanup and publication destinations first. Never use owner credentials as template parameters.

## Build once

1. Run `npm ci`, `npm run check` and `npm run test:server`. Build the tested Linux x64 Server image with the [portable Dockerfile](../../../docker/server/Dockerfile). Keep the correct release source and both the previous and new digests. Record the registry manifest digest after pushing to your authorised repository. Never use a tag as the launch pin.
2. For an internal rehearsal use an immutable private ECR repository in us-east-1 and a private versioned S3 bucket in that account. The host only receives pull access for that repository and token issuance. For publication use a public read-only registry and an approved S3 release bucket with HTTPS-only, versioned, immutable object keys. Never weaken public access protections on a customer bucket.
3. Set `image` to the full repository and digest such as `registry.example.org/code60/server@sha256:…`. Set `bucket` to the release bucket name without dots and `CODE60_TEST_SERVER_IMAGE` to the tested local image. Check the current US East pricing assumptions and refresh the cost test if needed.

```sh
npm run test:server:aws
npm run release:server:aws -- --image "$image" --bucket "$bucket"
dir=release-assets/aws
file=$(ls "$dir"/code60-server-*-aws-v1.json)
key=$(node -p "require('./$dir/manifest.json').key")
cfn-lint -t "$file" -r us-east-1
cfn-guard validate --rules docker/server/aws/security.guard --data "$file"
shellcheck docker/server/aws/bootstrap.sh docker/server/aws/code60-server
aws cloudformation validate-template --region us-east-1 --template-body "file://$file"
```

Use a clean output directory per release. The JSON template includes the host installer, service, proxy and zone preflight. The release, template format and SHA-256 identify the regional S3 key. The local preview disables launch. Compare IAM and network changes, check management event logging and inspect the release's service validation results before execution.

## Stage and exercise

Upload exactly the reviewed bytes once, then verify. For a private rehearsal include `--internal`. The CLI checks the template with authenticated S3 access and confirms the private digest in ECR. The resulting HTML file is for operators of that account only.

```sh
aws s3api put-object --region us-east-1 --bucket "$bucket" --key "$key" \
  --if-none-match '*' --server-side-encryption AES256 --content-type application/json --body "$file"
npm run release:server:aws -- --image "$image" --bucket "$bucket" --verify --internal
```

- Follow the generated button and confirm the regional console, HTTPS S3 URL, name, price inputs and IAM acknowledgement. For automation use `manifest.json`'s `url` with CloudFormation create-stack or a CREATE change set. Use the same parameters, CAPABILITY_IAM and a stable client request token. Inspect validation with `aws cloudformation describe-events`. Track the stack ID and physical IDs. Do not retry a lost response under another name.
- After CREATE_COMPLETE, run `npm run verify:server:aws -- --stack "$stack"` from an allowed network (any IPv4 network when ClientCidr is blank) with permission to read stack outputs and resources, EC2 instances, volumes and security groups, SSM associations, Cognito user pool and MFA settings, DLM policies and load balancers, listeners, rules and target health. On clean infrastructure verify the external redirect, MFA invitation and enrollment, rejection of public sign-up and unpaired writes, a private readiness response without application data and no direct gateway access. Confirm the runtime digest matches Compose. Pair, run a campaign, review its streamed transcript, reconnect and inspect the worktree.
- Exercise bootstrap failure and retry with a new test-only release pin. Confirm a failed install sends no invitation. Check stack update and replacement after draining. Observe DLM create a scheduled recovery point, restore it and verify the campaign and handover. Never allow two active copies. Delete the disposable stack and verify DNS, retained storage and recovery before explicitly cleaning up test-only disks and snapshots. Record costs and any residual validation records.

## Private rehearsal, 2026-12-29

The us-east-1 rehearsal of `1.0.0-alpha.28-portable.1` used private S3 and ECR. Account eligibility blocked the 4-vCPU default. The retry used m7i-flex.large with 200 GiB encrypted storage. Verified the Cognito challenge, interactive owner sign-in and browser pairing, rejection of unpaired connections, retention change and a drained update to a new image digest on the same host.

After source deletion a replacement restored a stopped EBS snapshot with the invitation resource omitted. It started held and resumed with the original installation identity, four checked databases and the same Git commit. Authoritative DNS resolved the replacement while the local resolver cached the earlier deletion.

Before publishing, repeat acceptance with the final artifacts in a clean account. Include the first campaign and stream, a scheduled DLM snapshot with campaign data and recovery. The private run used an on-demand snapshot. The campaign and streaming journeys ran locally.

## Public artifact rehearsal, 2026-12-30

The `1.0.0-alpha.29-portable.1` test used public ECR and a versioned S3 bucket. The initial small stack reported success before the first Systems Manager execution finished. The final template adds `ServerReady`. It requires a signal from the host after the installation, target health and Cognito redirect checks. The invitation depends on both the association and this signal.

A change set on the same rehearsal stack added the gate without replacing the host or disk. CloudFormation received the signal, then completed the update. The live template matched the public JSON. The release verifier checked the private host, storage, backup schedule, target health, MFA policy and redirects. This run did not exercise interactive MFA, a scheduled restore or a second clean install of the final template.

## Publish after acceptance

Use the public release registry and bucket. Revalidate the final pin and repeat acceptance for the final template. Run the verification command without `--internal` to check anonymous template retrieval and the registry manifest. Publish `guide.md` and `index.html` beside `server-v2.json` at the same immutable prefix. Set HTML content type for the launch page. Use `release.md` in the GitHub release and attach the downloadable versioned JSON. Test the published links from a separate account. Never attach a sandbox manifest, credentials, private host details or a presigned URL.

## Desktop launch

Desktop and the release page share the price calculation and CloudFormation link builder in `src/renderer/aws-launch.ts`. After public verification, set `templateUrl` to the exact HTTPS URL in the public manifest. Keep the previous URL available for older apps. Run `npm run test:server:aws` and the Remote Access browser tests. Confirm the release, region, settings and template hash before packaging Desktop. A new Desktop version can continue to launch a previous Server release.
