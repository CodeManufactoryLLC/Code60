# Code60 Server

**Status** — Stages 1–5 are implemented as previews. Start with [private installation](../../knowledge/operations/distribution/server.md), [remote access](../../knowledge/operations/distribution/server-remote.md) or [portable recovery](../../knowledge/operations/distribution/server-portable.md). The [AWS launch profile](../../knowledge/operations/distribution/server-aws.md) targets us-east-1. Follow the [AWS release gates](../../knowledge/operations/distribution/server-aws-release.md) before publication. The [Cloud compatibility rehearsal](../../knowledge/operations/distribution/server-cloud.md) uses operator-supplied VMs, private mutual TLS and local agents. The paid service, automated VM creation and customer accounts remain future work.

**Stage 6 preview** — [Guided setup](../../knowledge/operations/distribution/remote-setup.md) adds a temporary email-protected Desktop link, an HTTPS server launcher, a dedicated Linux VPS installer and AWS first-login guidance.

**Agreed release scope** — The first Server release includes [one-click deployment to Amazon EC2](#one-click-aws-deployment) alongside the provider-independent Compose installation.

## 1. Intent

Run Code60 on an always-on machine. Open its usual interface in a browser, start a campaign, close the laptop and return from another device to review the work. The machine running Server owns the repositories, credentials, agent processes and campaign history. The browser can go away.

A person can operate Server on their own infrastructure without a Code60 account, subscription or connection to Code60 Cloud. A paying Cloud customer gets the same application with Code60 operating it for them. **Cloud must be able to provision an ordinary release of Server, run it unattended and return the person's work in a form they can run themselves.**

### First successful session

1. The operator supplies persistent storage and a private HTTPS address, then starts the published Server image. The setup check reports whether the instance is ready and how to fix any missing prerequisite.
2. The owner opens that address, pairs the browser and sees which machine will run the work. They connect an agent provider, open a repository on that machine and create a campaign with a delivery limit of **Up to a pull request**.
3. They close the browser. The agents keep working. A merge that needs the owner's consent stays pending.
4. On another paired device, the owner takes control, opens Campaign Home, reads the changes and answers the pending decision. The original tab can no longer act.
5. Later, the owner can move that installation to another host, including a Cloud host, without recreating the campaign.

### Scope

An **instance** is one running Code60 installation with one owner, one active writer and its own persistent storage. It can hold multiple projects and campaigns. An **operator** is the person or service responsible for the installation. In self-hosting the owner usually does both jobs. In Cloud the operator provisions the instance without taking part in campaign decisions.

| Responsibility | Code60 Server | Code60 Cloud |
|---|---|---|
| Browser, campaigns, assistants, agents, schedules and delivery | Same release image and application behaviour | Runs that image unchanged |
| Compute, network, domain and HTTPS | Operator supplies them | Code60 provisions and maintains them |
| Sign-in and recovery | Operator controls access and pairing | Code60 authenticates the owner and automates enrollment |
| Updates, backups and restore | Operator runs documented procedures | Code60 schedules and verifies the same procedures |
| Service plans, billing and fleet monitoring | No dependency | Managed outside Server |

The proposed first target is the existing Linux x86-64 container. One browser controls one instance at a time. Shared team workspaces, cross-host campaign aggregation, distributed workers, a public ACP endpoint, native service installers and Cloud billing are outside this release. Existing desktop, local Docker and Remote Access (Beta) users keep their current defaults.

## 2. Requirements

### Installation and access

**SRV-1.1 Independent installation.** An operator can install a pinned release on a clean host using a maintained Compose example. After the image is available, installation, startup, pairing, local administration, backup and restore work with Code60-operated services unreachable. The setup guide identifies any external services required by the chosen agent or Git provider.

**SRV-1.2 Explicit exposure.** The Server deployment publishes its backend only on host loopback or an isolated private network shared with the reverse proxy. The operator configures one exact external HTTPS origin. The proxy serves the application at the root of that origin. A missing, malformed or insecure remote origin stops Server startup with a corrective message. A failed configuration never enables another listener.

**SRV-1.3 Provider independence.** Ship a private-network example and an internet-facing example behind an authenticated HTTPS gateway. Both use the same image and browser protocol. Operators can substitute a proxy, VPN, identity provider or hosting platform without patching Server. A public deployment requires an access policy at the gateway before any application route is reachable. Direct public exposure of the backend is unsupported.

**SRV-1.4 First connection.** The operator obtains a single-use pairing code through private administration. It expires after 60 seconds. Server limits pairing attempts, rejects reuse and binds the resulting session to this instance and origin. Remote pairing cannot be disabled. A network login alone grants no Code60 session.

**SRV-1.5 Returning devices.** The owner can remember a browser, see when each device last connected, sign out and revoke one or all devices. The operator can recover access and revoke devices without a working browser. Revocation closes affected streams and invalidates their sessions and pending credentials immediately. Changing origin or restoring onto another host requires fresh enrollment.

**SRV-1.6 Clear authority.** Before pairing, explain that the browser gains access to the whole instance, including its terminal and configured tools. Show the instance name, connection state and controlling device in the application. Identify server-side paths in file choosers. Hide or explain features that require a local desktop, loopback preview or unsupported login callback.

### Running campaigns

**SRV-2.1 Full workflow.** Use the existing UI to configure supported providers, select a server repository, create campaigns, message agents, inspect task and pull request progress, edit workspace files, review changes, set limits, approve or decline actions, stop work and archive campaigns. Document which provider sign-in flows work from a separate machine. Demonstrate at least one complete flow on a host without a desktop.

**SRV-2.2 One controller.** A second device explicitly takes control. Transfer eligible waiting confirmations with it and invalidate the former controller's authority before accepting a new decision. Reject stale actions, including decisions for a replaced file or commit. Pairing, reconnection and operator actions never count as approval.

**SRV-2.3 Disconnection.** Closing every browser leaves approved work, schedules, delivery checks and campaign limits in force while Server runs. Durable campaign decisions remain pending. Withdraw unanswered page-only prompts on detach according to existing rules. Show disconnected state, disable writes and refresh current state before allowing further action. Resolve a lost response using a receipt or authoritative state. If the outcome is unknown, say so and require review before retrying.

**SRV-2.4 Restart.** A process restart ends live connections. Restore saved work and reconcile unfinished deliveries under the existing [campaign delivery rules](../../knowledge/subsystems/campaign-delivery.md). Show interrupted runs and any action the owner must take. Never assume an agent process survived, repeat a prompt or issue a second merge because a response was lost.

### Operations and portability

**SRV-3.1 Storage ownership.** Keep application state and repository storage persistent across image replacement. Detect missing, replaced, read-only or already-owned storage before accepting work. Only an explicit first installation creates empty state. Starting a second writer against the same installation fails without modifying it.

**SRV-3.2 Private administration.** Provide documented, non-interactive operations for validating configuration, initialising storage, checking health and readiness, pairing, revoking access, draining work, backing up, restoring and resuming. Return versioned machine-readable outcomes and meaningful exit codes. Keep administration unavailable through the browser origin and agent tools.

**SRV-3.3 Safe maintenance.** Draining blocks new turns, scheduled starts and user edits while allowing in-flight work to settle. Report remaining work and unresolved effects. On timeout keep admissions closed and offer to resume or continue waiting. Stopping active work requires a separate explicit action. A backup cannot report success while writes are possible.

**SRV-3.4 Portable backup.** A complete backup includes databases, campaign files, chats, tasks, decisions, schedules, settings, repository history, unpushed branches, linked worktrees and uncommitted files. Report every excluded or externally managed dependency before export. Exclude authentication material managed by Code60 and provider login stores. Treat the entire archive as sensitive because repositories and transcripts may contain secrets.

**SRV-3.5 Restore and migration.** Verify integrity, version compatibility, path safety, storage capacity and completeness before changing the destination. Restore into empty staging storage with fresh access credentials and all automatic work paused. Validate project and worktree references, show missing credentials and require an explicit handover before enabling execution. Failure leaves the original installation and any existing destination intact.

**SRV-3.6 Upgrade and recovery.** Document a tested upgrade from the previous supported release and recovery using its matching image and pre-upgrade backup. Refuse incompatible stored formats with a recovery instruction. A stale browser sees a reload instruction before it can write. A failed migration cannot start agents against partially migrated data.

### Cloud compatibility

**SRV-4.1 Same artifact.** A self-hosted operator and a Cloud provisioning service can start the same image digest with the same documented configuration, storage layout and administrative operations. No Cloud account check, entitlement service, provider SDK or billing branch is required in a campaign execution path.

**SRV-4.2 Isolated instances.** Each instance has separate storage, credentials, process and network boundaries. The hosting operator enforces compute, disk and network limits outside the application. The Cloud test deployment must prevent a workload from reaching another instance, host administration, infrastructure credentials or the provisioning service.

**SRV-4.3 Automated enrollment.** An operator can deliver a short-lived, single-use pairing proof to an authenticated owner through a private channel. Bind the proof to the intended instance and origin. Keep it out of URLs, access logs and analytics. Cloud verifies account ownership before requesting the proof. Server validates it and issues the usual browser session. Self-hosters can use the same mechanism.

**SRV-4.4 Service independence.** An outage of the provisioning or billing service cannot grant access, approve work or corrupt a running instance. Existing work follows local policy while compute remains available. If the external gateway cannot verify an identity, it denies new access. Provisioning retries cannot create a second active copy of an instance.

### One-click AWS deployment

**SRV-5.1 Launch from the release page.** Every Server release ships a **Deploy Code60 Server on AWS** button, a downloadable versioned CloudFormation template and a setup and recovery guide. The button opens a [CloudFormation quick-create form](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cfn-console-create-stacks-quick-create-links.html) in the operator's AWS account for the selected supported region. Pin the template and Server image to that release. The same template accepts automated deployment without the console.

**SRV-5.2 Informed launch.** Before the operator creates anything, list prerequisites, required AWS permissions, supported regions and estimated recurring costs for the chosen configuration. Include compute, storage, backups, load balancing, outbound connectivity and traffic assumptions. Identify AI provider charges separately. The operator reviews the inputs and IAM permissions and chooses **Create stack** once. No manual server installation, DNS edits or SSH access are required on the supported path.

**SRV-5.3 Ready for first use.** Provision the network, compute, storage, HTTPS, owner sign-in and backup policy in one stack. Report success only after the pinned Server is ready, its storage is mounted and the authenticated entry point is healthy. Return the HTTPS URL, instance ID, release and first-login instructions. Keep passwords, pairing proofs and provider keys out of links, stack parameters, outputs, user data and logs.

**SRV-5.4 Safe lifecycle.** On failure identify the failed step, how to retry and any resources still incurring charges. Support an in-place stack update and a documented replacement procedure that preserves a single writer. Retain data volumes, recovery points and access to their encryption keys through replacement and deletion. Provide a separate, explicit cleanup procedure for retained data and costs. Leave the operator's existing domain and hosted zone intact.

## 3. Design

### Start with the existing gateway

The [Docker distribution](../../docker/README.md) already runs a foreground gateway with a persistent home, mounted projects, a default SQLite database and private health and pairing commands. The [container entry point](../../src/gateway/container.ts) accepts an exact browser origin. The [gateway](../../src/gateway/server.ts) requires pairing for non-loopback container origins. The [LAN feature](../../knowledge/operations/getting-started/remote-access.md) has remembered devices and revocation.

The existing Compose example fixes the browser origin to loopback. Its container pairing flow and the LAN remembered-device flow are separate. Add an explicit Server deployment profile and share the device lifecycle code. Keep the LAN listener's private-address checks and the local application's trust rules intact.

```text
Owner's browser
    │ HTTPS, one origin
    ▼
Operator's reverse proxy or authenticated gateway
    │ private connection, original Host and Origin
    ▼
Code60 Server ── gateway ── application and scheduler ── agents and Git
    │                             │
    │                             └── persistent home and project volumes
    └── private operator interface, outside the browser route
            ▲
            └── self-hosted operator or Cloud provisioning service
```

The browser uses the existing typed operations and server-sent events. ACP stays between Code60 and its agent providers. An independent Server needs no connection to a central Code60 service.

### Deployment contract

| Input | Proposed behaviour |
|---|---|
| Release | Pin a published version and record the resolved image digest for recovery. |
| External URL | Use the existing `CODE60_ORIGIN`, for example `https://code60.example.org`. Match scheme, hostname and port exactly. |
| Internal listener | Retain `CODE60_BIND` and `CODE60_PORT` with container port 6060 by default. Restrict host publication separately. |
| Persistent home | Mount a private volume at `/home/node` for each instance. Keep databases outside project trees. |
| Projects | Mount persistent repositories under `/workspaces`. Declare chooser roots through `CODE60_WORKSPACE_ROOTS`. Record any additional worktree locations. |
| Identity | Assign a stable instance ID at initialisation and a display name. A restore gets a fresh installation identity while retaining project and campaign identities. |
| Secrets | Supply credentials through supported runtime secret sources or interactive sign-in. Keep operator credentials and Cloud infrastructure keys outside the workspace. |

The proxy preserves the configured Host and browser Origin, streams `/api/events` without buffering, handles long-lived connections and never retries mutations. It rejects management paths and strips client-supplied identity and forwarding headers. The gateway independently enforces its origin, session, controller and operation checks. A proxy on a different machine needs a protected upstream connection. Do not serve development assets, preview origins or management endpoints on the Server origin.

A chooser root limits navigation. Agents and terminals execute with the runtime user's permissions. Give the instance only its own volumes and credentials. Keep the container engine socket, host filesystem and Cloud management network inaccessible. Treat an instance as one trusted owner's execution environment. For the Cloud pilot, use a separate virtual machine per owner and verify isolation before admitting customer workloads.

### AWS reference deployment

1. **Prepare.** The operator needs an AWS account with deployment permissions, an administrator email and an unused hostname in a delegated public Route 53 zone in that account. In template v2, leave ClientCidr blank to sign in from any IPv4 network or supply a trusted public /24 to /32. Never drop an existing restriction during an update. The template uses [automatic DNS validation](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-certificatemanager-certificate.html) for the certificate. Document the general Compose path for other DNS providers.
2. **Configure.** The launch form asks for a server name, hosted zone, hostname, administrator email, instance size, data volume size and backup schedule and retention. Propose four vCPUs, 16 GiB RAM, 200 GiB encrypted gp3 storage and daily snapshots as editable starting values. Validate region support and refuse an occupied hostname without overwriting its records.
3. **Provision.** Create a VPC, public load balancer across two availability zones, private Linux x86-64 EC2 host, outbound NAT and a separate encrypted EBS data volume for persistent home and repositories. Mount and verify storage before starting the same Server image as Compose. Give the host only the permissions needed for bootstrap and Systems Manager. Deny agent access to instance metadata and host credentials.
4. **Protect the browser route.** Point the hostname at the Application Load Balancer. Use an AWS Certificate Manager certificate and [Cognito authentication](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-authenticate-users.html) with invitation-only enrollment and mandatory MFA. Allow inbound application traffic to the host only from the load balancer over a private TLS connection. Keep Server on loopback behind the host proxy. Give the load balancer a private readiness check that returns no instance data. Preserve the exact browser origin and streaming rules above.
5. **Connect.** The owner accepts the invitation, sets up MFA and opens the stack URL. Guide them through obtaining a fresh pairing code privately via Systems Manager Session Manager. After pairing, the owner connects Git and AI providers in Code60. Installation is complete before any provider credentials are supplied.
6. **Maintain.** Show how to inspect backup status, restore to a replacement host, review stack changes and drain before maintenance. Scheduled EBS snapshots cover infrastructure recovery. Use the stopped export procedure for a portable application backup. Before deleting the stack, record retained resource IDs and recovery instructions outside it.

Keep AWS provisioning in release assets outside the Server runtime. Cloud can submit the same template with owner-specific parameters and use the private operations below. The Cloud service owns account verification, billing and orchestration across instances.

### Operator workflow

Use the signed gateway commands for live inspection, readiness, pairing and revocation. The [operator functions](../../docker/server/operations.sh) combine these with the network-isolated storage service for explicit installation, maintenance, encrypted transfers and handover. The version registry covers control records and portable bundles.

| Operation | Observable outcome |
|---|---|
| Validate and initialise | Check origin, storage identities, ownership and writable paths. Repeating initialisation with identical inputs returns the existing identity. A mismatch reports a conflict. |
| Start and inspect | Distinguish a live process from an instance ready for browser traffic. Report release, identity, storage health, maintenance state and whether agent setup remains. Missing provider credentials allow setup. |
| Pair and revoke | Return a proof only to an authorised caller on request. Show device metadata without credentials. Revocation works even when the browser is unavailable. |
| Drain and stop | Pause admissions, finish work and close stores. Return a clean-stop result before the operator copies data. Keep the maintenance state across restart. |
| Export and verify | From stopped storage, create an encrypted bundle with a versioned manifest, component inventory, logical roots, release and integrity checks. Report omissions and recovery requirements. |
| Restore and resume | Validate into staging, check repositories and linked worktrees, then open in maintenance mode. Allow owner inspection and credential setup. Resume once the prior writer is retired. |

Keep installation identity, maintenance state and snapshot ownership under operator control outside agent-writable storage. Use the same private operations for manual and automated deployment. A request ID and stored outcome make repeated lifecycle requests safe. Never return a reusable secret from a status or retry response.

### Moving an installation

1. Drain the source, stop its service and disable automatic restart. Stop other writers to the repositories. Record the last successful backup and the image digest.
2. Export the stopped installation. Give the owner the encrypted bundle and a separate recovery key they can use without the original operator. Inventory excluded files and credentials. Keep the source intact.
3. Verify and restore the bundle with the same in-container paths. Report any missing mount. Start the destination in maintenance mode. The owner can inspect data, pair a device and reconnect credentials. Block terminal access, agents, scheduled runs and external writes.
4. Verify the restored work and reconcile pending deliveries. Before resuming, the operator confirms that the source cannot start again. An installation lock cannot detect an independent copy on another machine. Cloud must enforce exclusive execution across hosts. Self-hosters get an explicit handover checklist.
5. If validation fails, stop and disable the destination before returning to the source. After the destination accepts writes, moving back requires a fresh export so those changes survive.

### Diagnostics and security review

Log lifecycle outcomes, denied access, enrollment, revocation and changes of control with time, instance ID and opaque request or device IDs. Exclude prompts, file content, tokens and credentials. Bound log retention and keep logs private. Surface disk exhaustion, lost storage, stalled startup and failed backups with a recovery action. Never delete work to free space automatically.

Review session handling against [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), transport configuration against [OWASP TLS guidance](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html) and the backup procedure against [SQLite's backup cautions](https://sqlite.org/howtocorrupt.html). Test isolation with real agent and terminal processes.

## 4. Delivery plan and acceptance

Each stage ends with a working deployment. The Cloud compatibility test uses an automated operator in a second environment. It requires no customer accounts, billing system or production Cloud infrastructure.

| Stage | Deliverable | Release gate |
|---|---|---|
| 1. Private preview | Pinned image, Compose profile, origin validation, persistent mounts, paired access and a headless provider guide | On a clean host with Code60 services blocked, pair over private HTTPS and complete the first campaign workflow. Recreate the container and reopen the same work. |
| 2. Remote beta | Authenticated proxy example, device lifecycle, disconnect recovery and private operator controls | Run the same workflow through two independently configured proxies. Demonstrate takeover, revocation and streamed updates during a long turn. Pass the access and failure tests below. |
| 3. Portable Server | Maintenance mode, backup, restore, upgrade and rollback procedures | Move a populated instance to a clean second host, verify its contents and resume safely. Recover a failed upgrade. Publish operator and recovery guides. |
| 4. One-click AWS deployment | Release button, pinned CloudFormation template, cost estimate and operator guide | Follow the published link in a clean AWS test account with the documented prerequisites. Complete the AWS launch and lifecycle tests below before publishing Server. |
| 5. Cloud compatibility | Automated provisioning, enrollment, isolation and return to self-hosting | Provision two isolated instances from the same digest, exercise both concurrently, export one to an independently operated host and resume it with Cloud unreachable. |
| 6. Installation and onboarding | Desktop link, VPS setup and guided AWS sign-in | Pair outside the LAN without router changes. Confirm control transfer, withdrawal, HTTPS login and recovery. |

### Required acceptance tests

| Test | Passing evidence |
|---|---|
| Access boundaries · SRV-1 | Reject an unauthorised gateway request, wrong Host or Origin, forged forwarded identity, expired or reused proof, revoked device and browser request to management. A valid owner can still pair and act afterwards. |
| Live control · SRV-2 | Disconnect during a turn, let an agent finish, switch devices during a confirmation and reject the old tab's answer. The new controller sees the current record and can start another turn. |
| Uncertain delivery · SRV-2 | Lose the response to a delivery, restart and reconcile against the recorded commit. Show the outcome or request review. Observe no duplicate external action. |
| Storage failure · SRV-3 | Remove a required mount, fill a volume and attempt concurrent startup separately. Refuse unsafe work, preserve existing records and recover after repair without creating a replacement database. |
| Recovery · SRV-3 | Reject a damaged or newer unsupported bundle without touching live data. Restore a valid one with dirty worktrees, an unpushed branch, a pending decision and a schedule. Verify file contents and Git links. No old browser credential works and no scheduled turn starts before resume. |
| Handover · SRV-3 and SRV-4 | Let draining time out with a running worker. Verify no new turn starts and the owner can resume. Repeat after the worker exits. Interrupt a move before handover and recover the source. Complete a second move and observe only the destination running the next scheduled turn. |
| Cloud rehearsal · SRV-4 | Repeat provisioning after a lost response. Verify one active writer, cross-instance access denial, no credential sharing and no access to operator services from an agent. Remove the provisioning service and verify continued approved work. |
| AWS launch · SRV-5.1–5.3 | Validate the template and launch link for every supported region. From one stack submission reach the correct HTTPS origin, sign in, pair and run the first campaign workflow. Verify the Compose image digest, live event streaming and rejection of direct backend access, public sign-up and unpaired writes. |
| AWS lifecycle · SRV-5.4 | Exercise failed bootstrap, retry, upgrade and replacement. Restore a scheduled snapshot and verify campaign data. Delete the test stack and confirm the application is unreachable, retained data remains recoverable, the hosted zone survives and the guide accounts for all remaining charges. |
| Regression · all | Recheck local Docker, desktop and LAN pairing, previews and administration. Verify a stale browser cannot mutate a newer backend. |

Use hermetic fixtures, a controlled provider and a local Git remote for automated tests. Run a separate release smoke test with a supported provider. Update the [deployment model](../../knowledge/architecture/c4/deployment.md), [compatibility matrix](../../COMPATIBILITY.md), [version registry](../../src/contracts/versions.ts), generated capabilities and operator guides with each shipped change.

### Decisions for review

- **First platform.** Start with Linux x86-64 Docker to reuse the published image. Decide when native services and ARM64 images need release support.
- **Internet access.** Require an external identity gateway for public deployments. Decide whether a later Server release should also manage identity directly.
- **Maintenance.** Start with stopped backups and stable in-container paths. Measure downtime on large repositories before promising online snapshots or arbitrary path remapping.
- **Cloud pilot.** Start with one owner per isolated machine and owner-supplied provider credentials. Decide service plans, managed inference and team access separately.
