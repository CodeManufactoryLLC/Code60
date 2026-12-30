---
id: KB-OPS-026
title: Launch Code60 Server on EC2
domain: operations
kind: runbook
status: active
summary: Review the cost, launch a private EC2 writer, sign in through Cognito and recover encrypted Server storage.
updated: 2026-12-29
code_refs:
  - docker/server/aws/template.mjs
  - docker/server/aws/bootstrap.sh
  - docker/server/aws/code60-server
  - docker/server/aws/code60.service
related:
  - KB-OPS-023
  - KB-OPS-025
  - KB-OPS-027
  - KB-ARCH-006
tags:
  - server
  - deployment
  - aws
---

# Launch Code60 Server on EC2

**Release candidate.** Use the launch page for the exact Server image you tested. This profile runs one owner in **US East (N. Virginia), us-east-1**. You pay AWS and your AI provider directly. Code60 Cloud is unnecessary. For other DNS providers or infrastructure, use [Compose](server.md).

## Before creating anything

- Use a delegated public Route 53 zone in the deployment account. Choose a new lowercase hostname below it, a reachable administrator email, an authenticator app and a stable public IPv4 egress address. Use your address with `/32` or a trusted network no wider than `/24`. No DNS edit, SSH key or provider token is needed. Confirm two usable availability zones, EC2 capacity and VPC, NAT, Elastic IP and ALB quotas.
- The deployment principal needs CloudFormation create, describe, update, rollback and delete access. Review permissions to create, tag, read, change and delete the template's EC2, EBS, VPC, Elastic Load Balancing, ACM, Cognito, Lambda, SSM association and DLM resources. Allow Route 53 GetHostedZone, ListResourceRecordSets, ChangeResourceRecordSets and GetChange on the chosen zone and changes. Allow reading the template, the public Amazon Linux AMI parameter and use of the account's EBS encryption key.
- Review IAM role, inline policy, instance profile and PassRole access for EC2, DLM and Lambda, and service-linked role creation on first use. Acknowledge **CAPABILITY_IAM**. The signed-in operator also needs Session Manager start, resume and terminate permissions on this host and its shell document. Restrict that access like root. Enable durable CloudTrail management logging. Ensure interactive pairing sessions will not record codes. Never use Run Command to retrieve a proof.
- The host has no public address. Only the load balancer reaches its TLS port. The edge admits your network and the NAT address used for its launch test. Cognito requires an invitation and software-token MFA. Browser pairing remains separate. Anyone with control can run code, so use trusted repositories and devices.

**Free plan accounts.** Check `aws freetier get-account-plan-state --region us-east-1`. On a Free plan use the eligible m7i-flex.large (2 vCPU, 8 GiB) instead of the 4-vCPU default. Verify eligibility with `aws ec2 describe-instance-types --region us-east-1 --filters Name=free-tier-eligible,Values=true`. At $0.09576/hour the smaller configuration estimates $163.89/month before credits. Other services may cost money.

## Budget

The launch page recalculates the estimate as you change size, storage and retention. Illustrative Linux on-demand prices in USD use 730 hours. Verify current rates before launch. At the defaults the estimate is **$234.15/month**.

| Component | Assumption | Monthly |
|---|---|---:|
| [EC2](https://aws.amazon.com/ec2/pricing/on-demand/) | m6i.xlarge, 4 vCPU, 16 GiB at $0.192/hour. Double for m6i.2xlarge | $140.16 |
| [gp3 and snapshots](https://aws.amazon.com/ebs/pricing/) | 40 GiB root + 200 GiB data at $0.08. Seven daily points, 50% used and 2% change per day at $0.05 | $25.40 |
| [Load balancer](https://aws.amazon.com/elasticloadbalancing/pricing/) | $0.0225/hour plus one LCU at $0.008/hour | $22.27 |
| [NAT and IPv4](https://aws.amazon.com/vpc/pricing/) | One NAT at $0.045/hour plus 25 GB at $0.045 and three IPv4 addresses at $0.005/hour | $44.93 |
| Traffic and [DNS](https://aws.amazon.com/route53/pricing/) | 10 billable outbound GB at $0.09 plus $0.50 for the existing zone | $1.40 |

Totals use unrounded values. Extra addresses, regional transfers, authentication usage, logs, taxes, retained volumes, snapshots and private release storage may cost more. Stopping the instance leaves network and storage charges. **AI usage is separate.**

## Create and connect

1. Select **Deploy Code60 Server on AWS** on the verified release page. Sign in to the intended account. Review the [quick-create form](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cfn-console-create-stacks-quick-create-links.html), choose a unique stack name, enter the inputs above and leave RestoreSnapshot empty. Review the sizes and backup interval. Choose **Create stack** once.
2. Track Events. A DNS check precedes the VPC and certificate. ACM validates automatically. Systems Manager installs the digest, checks EBS, starts Server and verifies the gateway, target and Cognito redirect. A failed check blocks the invitation. Wait for CREATE_COMPLETE and record ServerUrl, ServerRelease, ServerImage, InstanceId, VolumeId and BackupPolicy outside the stack.
3. Accept the Cognito email invitation, open ServerUrl, change the temporary password and enroll an authenticator. In EC2 select the output instance and **Connect → Session Manager**. Alternatively, with the AWS CLI and Session Manager plugin on your computer, run the stack's `ConnectCommand` locally. Wait for the remote prompt. Only **inside the EC2 shell** run `sudo /usr/local/sbin/code60-server inspect`, then `sudo /usr/local/sbin/code60-server pair`. Enter the one-use `code` in Code60 within 60 seconds. Use `exit` to return to your computer. Keep it out of tickets, recordings and logs.
4. Connect the AI provider and Git in Code60 following the [campaign setup](server.md#3-start-a-campaign-without-a-desktop). For host commands substitute `sudo docker exec -u node code60` for `server_compose exec code60`. Verify a campaign and its stream from the paired browser.

## Diagnose and maintain

On a disk probe error, verify the EBS ID and use `sudo wipefs --no-act --output TYPE --noheadings <device>` to inspect the signature without modifying storage. Recovery requires an ext4 filesystem.

On failure inspect CloudFormation events and the Install association execution details. Check ZoneReader permissions, delegation and unused hostname first. For a stalled host check NAT, SSM registration, registry pull access, the volume ID and the failing bootstrap step. Use `sudo journalctl -u code60` and `sudo findmnt /srv/code60`. Never reformat a missing or unrecognised disk. Fix the cause before retrying. After rollback record and inspect retained volumes and snapshots. Remove a failed stack only after securing its data. Retry with a fresh name or a recovered volume.

In the private host shell define `server() { sudo /usr/local/sbin/code60-server "$@"; }`. Use `server drain change-1 120`. Timeout leaves work closed. Continue waiting or run `server cancel cancel-1`. For a stopped portable export use `server report`, `server backup copy-1` and `server verify copy-1` with a separate random recovery key on stdin. The file is under `/srv/code60/transfer`. Follow [portable recovery](server-portable.md) for the key and exclusions.

Review a change set before updating. Retention, interval and client network changes can be in place. The [launch template](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/create-launch-template.html) resolves the current Amazon Linux 2023 AMI at instance launch. Inspect changes with `aws cloudformation describe-change-set --change-set-name <arn> --include-property-values`. Cancel if an unexpected Host replacement appears. For OS refresh, create a replacement from a backup. Before an image change drain and back up, keep the old digest and check compatibility. Change only to a compatible release. Check the association, `server inspect` and the HTTPS challenge after update. Stop a held gateway with `sudo systemctl stop code60`, then `server resume change-2` and `server ready`. Expand ext4 with `resize2fs` on the verified mounted device after growing EBS. Do not shrink disks. Treat host, zone and identity changes as replacements.

## Recover and remove

1. Inspect Data Lifecycle Manager policy status and completed EBS snapshots filtered by VolumeId. Scheduled snapshots are crash recovery points. Prefer a stopped export when moving between installations. Check Git and provider outcomes before retrying uncertain actions.
2. Drain the source and disable it with `sudo systemctl disable --now code60`. Stop the EC2 instance and prevent it from restarting. For planned replacement take a final stopped snapshot and wait for completion. Launch another stack with a new hostname, the snapshot ID and a disk at least as large. Never attach two writers. Keep the old stack intact until validation passes.
3. Restored infrastructure includes the host signing key. Startup holds admissions and revokes old browser grants. Check `server inspect`, pair, compare projects, decisions, repository history and credentials. To abort, disable the replacement before restarting the source. To commit, retire the source permanently, stop the held gateway, run `server resume recovered-1`, then verify `server ready` and the next schedule. After new work, reverse the move only from a fresh backup. Use a portable restore with fresh keys if trust changed.
4. Before deleting, record the account, region, stack and image IDs, volume, encryption key, snapshot IDs and recovery procedure. Preserve access to the key. Drain and back up. Delete the stack, verify the HTTPS alias and target are gone and confirm the original hosted zone remains. Check for residual ACM validation CNAMEs before reusing the name. A DNS resolver can cache a missing name even after a new stack is ready. Prefer a fresh name.
5. **Separate destructive cleanup.** Identify retained disks and snapshots by the recorded IDs and stack tag. Only after verifying another recovery copy and receiving the owner's approval, delete unwanted available disks and snapshots individually in EC2. Check the Recycle Bin, KMS, CloudWatch logs, registry storage and billing. Preserve shared DNS, keys and release assets.
