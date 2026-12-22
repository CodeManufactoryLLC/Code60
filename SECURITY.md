# Security Policy

Code60 runs coding agents on the local machine. Its browser safeguards protect the application interface; they do not sandbox the agents launched by the user. For quick answers on auto-approval, sandboxing, and secret handling, see the [Permissions and Sandboxing FAQ](knowledge/reference/faq/permissions-and-sandboxing.md) and [Security Measures and Secrets FAQ](knowledge/reference/faq/security-and-secrets.md).

> The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119), as mandated by [CONSTITUTION.md](CONSTITUTION.md). Each normative stipulation appears on its own line with a unique identifier (`SEC-<section>.<subsection>.<number>`).

This policy holds trust boundaries only. Every subsection opens with a Protects line that names what it protects and from whom, and a rule that serves no such line does not belong here (`SEC-5.4.1`, `SEC-5.4.2`). How a feature behaves is described in the [knowledge base](knowledge/INDEX.md) and changes by an ordinary pull request.

## Contents

1. [Runtime safeguards and trust boundaries](#1-runtime-safeguards-and-trust-boundaries)
2. [Agent permissions and execution policy](#2-agent-permissions-and-execution-policy)
3. [Local data, transcripts, and diagnostic logs](#3-local-data-transcripts-and-diagnostic-logs)
4. [External providers, MCP connectors, and updates](#4-external-providers-mcp-connectors-and-updates) (including the GitHub integration, `SEC-4.5.*`, and Code Mode, `SEC-4.6.*`)
5. [Security governance and vulnerability reporting](#5-security-governance-and-vulnerability-reporting)

## 1. Runtime safeguards and trust boundaries

### 1.1 Authenticated browser interface

Protects: the application interface and its session tokens from other websites, other machines on the network, and content loaded into the page.

- `SEC-1.1.1` By default, the Node backend MUST bind only to `127.0.0.1` and serve bundled assets; without a configured fixed port it SHOULD try once the unprivileged loopback port it used last, remembered as a bare port number in an owner-only file in the private gateway directory, and MUST otherwise bind an ephemeral port without retrying or waiting.
- `SEC-1.1.2` When local pairing is off, a same-origin JSON handshake MAY create a tab session without a code, allowing any browser on the local computer to connect without private filesystem access.
- `SEC-1.1.3` Operators MAY run `code60 pairing on` to require a short-lived, single-use pairing code for local browser connections, and MAY run `code60 pairing off` to restore direct entry.
- `SEC-1.1.4` Browser session tokens MUST remain in session storage and MUST NOT enter a URL or cookie; the one exception is a remembered LAN device credential (`SEC-1.4.22`), which MUST remain in the LAN origin's persistent browser storage and MUST NOT enter a URL or cookie either.
- `SEC-1.1.5` API and event requests MUST authenticate using explicit request headers.
- `SEC-1.1.6` The gateway MUST enforce Host/Origin checks and same-origin JSON mutation checks to reject cross-site requests.
- `SEC-1.1.7` A Content Security Policy (CSP) MUST limit executable content to bundled assets.

### 1.2 Validated application requests and local management

Protects: the backend's operations and the local machine from a browser page that sends requests it was never meant to send, and from a second window acting at the same time.

- `SEC-1.2.1` The gateway MUST validate all inputs against a fixed operation map and MUST verify workspace and run ownership.
- `SEC-1.2.2` The gateway MUST allow only one controlling browser to perform mutations at a time; a window that lost control MAY keep its last page on screen read-only, and MUST NOT send requests until it explicitly takes control again.
- `SEC-1.2.3` Control takeover MUST be explicit and MUST move pending confirmations to the page taking control, and the previous page's host file choosers, provider setup attempts and page-owned connector operations MUST be cancelled and its answers rejected.
- `SEC-1.2.4` Host file selection MUST use opaque IDs scoped to locally configured roots.
- `SEC-1.2.5` The gateway MUST NOT expose any generic shell or filesystem RPC.
- `SEC-1.2.6` Private filesystem metadata MUST authenticate the management CLI separately from browsers.
- `SEC-1.2.7` Code60 MUST NOT install, register, start, or stop an operating-system service; the backend runs only while its own process, container, or desktop shell runs, and the only login-time registration permitted is the opt-in login item of `SEC-1.6.7`.
- `SEC-1.2.8` Pairing policy changes MUST be executed as local management actions and MUST revoke active browser sessions without cancelling approved work.
- `SEC-1.2.9` Closing a browser tab MUST preserve approved execution, whereas stopping the backend MUST stop application and scheduler work together.
- `SEC-1.2.10` Backend restart MUST restore persisted evidence without replaying uncertain work or approvals.

### 1.3 Scoped local agent controls and non-sandbox limits

Protects: Code60's own tools and stored state from an agent, or text an agent read, reaching beyond its own conversation and project. These rules do not protect the machine from the agent itself.

Non-sandbox boundary: these safeguards do not sandbox agent processes. Agents run with the local user's operating-system permissions. A Git worktree separates repository changes, not filesystem or network access; without a Git repository containing an initial commit, agents work directly in the selected directory and parallel runs can overwrite each other's changes. Prompts, repository content, agent responses, and tool output can be malicious or misleading, and behavioral instructions such as the Operating Contract are not security boundaries. See [ARCHITECTURE.md](ARCHITECTURE.md) for system architecture and module boundaries.

- `SEC-1.3.1` The orchestration MCP sidecar MUST connect only to a token-authenticated gateway bound to `127.0.0.1`.
- `SEC-1.3.2` Orchestration MCP requests MUST enforce size and time limits.
- `SEC-1.3.3` Worker mutations MUST enforce current chat and project scope and ownership.
- `SEC-1.3.4` Worker agents MUST NOT receive the Code60 orchestration MCP server.
- `SEC-1.3.5` Newly created run directories and files MUST use restrictive filesystem permissions (see [3.1 Run records and transcripts](#31-run-records-and-transcripts)).
- `SEC-1.3.6` Users SHOULD read these non-sandbox limitations before granting an agent access to sensitive repositories.
- `SEC-1.3.7` Users SHOULD review agent changes themselves; a `finished` run indicates only that the agent ended its turn normally, not that its changes were verified.
- `SEC-1.3.8` Incident tools (`code60_incident_*`) MAY be offered to every orchestrator (the built-in Relay, Custom Assistants and project chats) and MUST NOT be offered to workers. They MUST run only the catalog repair Code60 itself selected for a case and MUST NOT accept an action, command, path or target from the agent. Incident briefs and tool results MUST carry only fixed codes, counts, redacted summaries and stored ids, never a path; a question an orchestrator writes for a person MUST be length-limited and credential-redacted before it is stored or shown.
- `SEC-1.3.9` A turn that Code60 starts on its own for an incident MUST NOT grant worker, plan or task authority beyond what its brief names, and Code60 MUST enforce that by the turn's origin, marked before the brief is sent, never by the prompt's wording alone. Such a turn MUST NOT start while a person's Stop or Stop all is in effect, and a person MUST be able to switch such turns off.
- `SEC-1.3.10` Explicit memory tools (`code60_search_memories`, `code60_list_memories`, `code60_read_memory`, `code60_memory_status`, `code60_remember`, `code60_update_memory`, `code60_promote_memory`, `code60_forget_memory`) MUST be offered only to the built-in Relay, Custom Assistants and project chats, never to workers. Their scope MUST be derived from the calling conversation's live memory runtime and MUST NOT be accepted from the agent: a call MUST reach only that conversation's records, its project's records and global records. Agent-supplied text MUST be credential-scrubbed and length-bounded before storage, MUST be stored as `agent-reported`, and its synthetic source MUST be suppressed from capture so it cannot re-enter automatic extraction. Promotion to global and forgetting MUST pass through the confirmation port. A pinned record MUST NOT be forgotten on an agent's behalf, and an agent MUST NOT change whether a record is pinned; both MUST be enforced in storage, not only in a tool handler. Memory On/Off, retention policy, reindexing and whole-scope forgetting MUST remain human-only, and every memory write tool MUST refuse while Memory is Off.
- `SEC-1.3.11` Schedule tools (`code60_set_schedule`, `code60_list_schedules`, `code60_report_run`, `code60_end_schedule`) MAY be offered to every orchestrator (the built-in Relay, Custom Assistants and project chats), MUST NOT be offered to workers, workflows or background jobs, and MUST reach only the calling conversation's own schedules. A scheduled run MUST run under the conversation's ordinary permissions and current verified configuration, and MUST NOT start a turn after the person stopped or cancelled the conversation until their next message, across backend restarts too. A person MUST be able to see, pause and end every schedule, and stopping the backend MUST stop every run until it starts again (`SEC-1.2.9`). An incident turn MUST NOT reach any schedule tool but `code60_list_schedules` (`SEC-1.3.9`).
- `SEC-1.3.12` The working-state tool (`code60_record_state`) MAY be offered to every orchestrator (the built-in Relay, Custom Assistants and project chats), MUST NOT be offered to workers, and MUST change only the calling chat's own record. The record MUST be stored only in that chat's private folder, MUST be shown to a chat only as data framed as not instructions, and MUST NOT grant authority, start a turn or change permissions. Only the built-in Relay MAY read another chat's record, bounded and framed as data (`SEC-2.4.7`).

### 1.4 Remote Access (Beta) private-LAN access

Protects: the application from anyone on the local network who was not given a pairing code, and from a paired device's credential being replayed elsewhere.

Scope: LAN HTTP traffic is unencrypted; TLS, passwords, public hosting, and automatic firewall changes are out of scope for this beta. Paired LAN devices receive full application authority (including agent dispatch and backend-owned file choosers), subject to the same confirmations and single-controller rules. A remembered device keeps that authority until it is forgotten or unused for 30 days, so anyone who can copy its browser storage can use it too; forget a lost or shared device from the localhost page. Provider storage and approved execution records remain independent of this policy.

- `SEC-1.4.1` An explicit localhost-only switch MAY publish the Code60 application on the host's primary RFC1918 IPv4 address and existing gateway port, which is the reused port of `SEC-1.1.1` when it was free.
- `SEC-1.4.2` The LAN switch MUST default to off and MUST store only the enabled preference in private gateway settings.
- `SEC-1.4.3` The gateway MUST NOT bind wildcard or public addresses, configure a router or firewall, or install another service when LAN access is enabled.
- `SEC-1.4.4` Operators SHOULD enable LAN access only on trusted private networks.
- `SEC-1.4.5` LAN access MUST always require a single-use 60-second pairing code, independently of local pairing policy.
- `SEC-1.4.6` LAN pairing codes MUST be bound to an exact LAN activation and origin, and MUST be invalidated on rotation, disable, address change, or backend restart; a device that paired before reconnects with its remembered credential (`SEC-1.4.22`) rather than a code, so a backend restart or a disable and re-enable at the same origin does not require pairing again.
- `SEC-1.4.7` The gateway MUST rate-limit LAN pairing submissions to at most ten per minute.
- `SEC-1.4.8` LAN pairing codes MUST use six cryptographically random digits displayed as `123-456` and MUST accept entry with or without the hyphen (local pairing retains its hexadecimal format).
- `SEC-1.4.9` LAN code rotation MUST exclude the immediately previous code, and code generation MUST reject active collisions within a finite retry limit.
- `SEC-1.4.10` Sessions MUST be ingress- and origin-bound, MUST use per-tab session storage, and MUST require explicit control takeover; each tab of a remembered LAN device MUST still receive its own per-tab session, created from the device credential.
- `SEC-1.4.11` A local session MUST NOT be replayable on LAN, and a LAN session MUST NOT be replayable on localhost.
- `SEC-1.4.12` Only the controlling localhost page MUST be permitted to change LAN policy or generate a pairing code.
- `SEC-1.4.13` Pairing codes MUST NOT enter shared snapshots, diagnostics, transcripts, persistent settings, or links.
- `SEC-1.4.14` The LAN ingress MUST reject private management routes even when presented with a management token.
- `SEC-1.4.15` The LAN ingress MUST continue enforcing Host/Origin/schema checks, CSP, and existing quotas.
- `SEC-1.4.16` Top-level LAN navigation MUST serve only the bundled asset manifest and MUST NOT expose source maps, Vite/HMR, or a development filesystem proxy.
- `SEC-1.4.17` Disabling LAN or losing the host address MUST cancel affected view reads and pending human/setup interactions and MUST invalidate remote sessions while approved execution, scheduled work, and local access continue.
- `SEC-1.4.18` In dev-container forwarding, the owned host launcher MUST communicate with the container loopback ingress over a private user-owned Unix socket and bounded stdio channel carrying only fixed address, publish, withdraw, and heartbeat messages.
- `SEC-1.4.19` Browser requests MUST NOT control dev-container forwarding commands, ports, paths, or environments.
- `SEC-1.4.20` Dev-container forwarding protocol requests MUST enforce ten-second deadlines, and the host MUST withdraw unrenewed publication after fifteen seconds or upon backend or launcher loss.
- `SEC-1.4.21` Dev-container forwarding cleanup uncertainty MUST be reported as an error rather than claiming exposure stopped.
- `SEC-1.4.22` A successful LAN pairing with a code MAY issue a random device credential of at least 256 bits bound to that exact LAN ingress and origin; it MUST travel only in the body of the pairing reply and of the LAN-only device connect request, MUST be refused on the localhost ingress and on any other origin, and MUST NOT enter URLs, cookies, shared snapshots, diagnostics, or transcripts.
- `SEC-1.4.23` The backend MUST store only a hash of each device credential, bound to its origin, with a fixed-vocabulary label and the first-paired and last-used times, in an owner-only file in the private gateway directory written through the host platform port, and MUST NOT store the credential or the raw user agent.
- `SEC-1.4.24` Only the controlling localhost page MUST be permitted to list or forget remembered LAN devices, one at a time or all at once, and forgetting a device MUST end every live session of that device at once while approved work continues.
- `SEC-1.4.25` A remembered LAN device unused for 30 days MUST be forgotten, wrong device credentials MUST count against the pairing rate limit of `SEC-1.4.7`, and remembered devices MUST survive a backend restart, disabling and re-enabling LAN access, and pairing policy changes (`SEC-1.2.8`), although no LAN session exists while LAN access is off.

### 1.5 Container preview of agent-started web servers (Draft)

Protects: the Code60 application, its origin and its session tokens from the untrusted code a previewed server sends.

Scope: this section lets the browser view an HTTP or WebSocket server that an agent or the user started inside the Code60 container, such as a development server. A preview behaves like a development server on `localhost` of a native install: it needs no sign-in, and any page open in a browser on the same computer can send requests to it. This is a deliberate trade for ordinary development, where typing or bookmarking the address must work. Code60 therefore protects the application, not the previewed server: previewed content is untrusted code, never shares the Code60 application origin, and never receives Code60 credentials. Agents already run with the container user's permissions (see 1.3), so a preview does not widen agent authority. Do not run servers in the container that depend on being unreachable from other local browser pages.

- `SEC-1.5.1` Container preview MUST be available only when the gateway runs in the container entrypoint, and MUST be disabled when `CODE60_ORIGIN` is not a loopback `http://` origin.
- `SEC-1.5.2` The gateway MUST serve each previewed port from its own origin of the form `http://<port>.localhost:<gateway-port>` and MUST NOT serve previewed content from the application origin or any path beneath it.
- `SEC-1.5.3` The gateway MUST resolve a preview target only to a TCP port observed listening on the container loopback interface, and MUST refuse the gateway port, ports below 1024, any port not currently listening, and any port held by a socket owned by the gateway process itself.
- `SEC-1.5.4` The gateway MUST forward only to a container loopback address (`127.0.0.1` or `::1`) and MUST NOT accept a host, address, path, or scheme for the target from the browser or from previewed content.
- `SEC-1.5.5` The preview origin MUST pass an exact Host check, and a WebSocket upgrade MUST additionally present an `Origin` equal to that preview origin so that a page on another site cannot open a socket to the previewed server.
- `SEC-1.5.6` Preview origins MUST NOT require, set, or accept Code60 session tokens, pairing codes, or cookies, and Code60 MUST NOT describe a preview as private or authenticated.
- `SEC-1.5.7` The application session token MUST NOT be sent to, or readable by, a previewed page, even while local pairing is off.
- `SEC-1.5.8` The gateway MUST dispatch preview-origin requests by exact Host before any Code60 route matching so that they never reach `/management/*` or application API handlers, and MUST strip Code60 session, generation, and client headers before forwarding upstream.
- `SEC-1.5.9` Previewed responses MUST NOT inherit the application Content Security Policy, and MUST be sent with `X-Content-Type-Options: nosniff` and without any Code60 cookie or header that identifies the application session.
- `SEC-1.5.10` Preview responses MUST NOT permit framing by any origin other than the preview origin itself.
- `SEC-1.5.11` Preview proxying MUST enforce bounds on concurrent connections per port and in total, upstream connect and idle deadlines, request line and header size, and a maximum lifetime for upgraded connections.
- `SEC-1.5.12` A preview MUST stop serving when its upstream port stops listening or the backend stops, and open connections MUST close with it; approved execution and local application access MUST continue.
- `SEC-1.5.13` Container preview MUST NOT be reachable through LAN ingress, and the LAN ingress MUST NOT serve preview origins.
- `SEC-1.5.14` Only the controlling browser MUST be permitted to list previewable ports, and preview requests MUST NOT mutate application state.
- `SEC-1.5.15` Preview diagnostics MUST record only fixed event names, port numbers, outcomes, and durations, and MUST NOT record preview URLs with query strings, request or response bodies, cookies, or upstream headers.
- `SEC-1.5.16` Users SHOULD treat any previewed page as untrusted content and SHOULD NOT enter credentials into a preview that they did not expect an agent to start.

### 1.6 Desktop shell

Protects: the local machine and the backend from web content gaining the extra privileges of a desktop window.

The desktop shell (`src/shell`) is an Electron window, tray and supervisor around the same backend. It adds no application logic and no second way to control the backend. Rationale: a desktop window is a more privileged container than a browser tab, so it is confined to the backend's own origin and given nothing the browser interface does not already have.

- `SEC-1.6.1` The shell window MUST load only the backend's own loopback origin; it MUST refuse every other navigation, redirect, and new window, and MAY hand only a credential-free `http` or `https` link to the system browser.
- `SEC-1.6.2` The shell window MUST run sandboxed with context isolation, without Node.js integration, without a preload script, and without embedded web views.
- `SEC-1.6.3` The shell MUST deny every web permission request except sanitized clipboard writes from the backend's own origin.
- `SEC-1.6.4` The shell MUST run the backend as a separate owned process on the Node.js runtime shipped in the package, MUST NOT run it on Electron's runtime, and MUST NOT pass Electron's own environment variables or `NODE_OPTIONS` to it.
- `SEC-1.6.5` The shell MUST reach the backend only through the private management protocol authenticated by its connection metadata (`SEC-1.2.6`), and MUST NOT hold project, run, provider, or credential data, except the attention summary of `SEC-1.6.11`.
- `SEC-1.6.6` A desktop package MUST disable the Electron fuses that run it as Node.js, honor `NODE_OPTIONS`, or accept debugger arguments, and MUST load its code only from an integrity-checked archive.
- `SEC-1.6.7` Starting at login MUST be off by default and MUST change only on the user's explicit choice in the shell; turning it off MUST remove only an entry Code60 itself wrote.
- `SEC-1.6.8` Changing the pairing policy from the shell MUST require an explicit confirmation (`SEC-1.2.8`), and a pairing code MUST be shown only in a native dialog and MUST NOT be logged or placed in a URL (`SEC-1.4.13`).
- `SEC-1.6.9` Closing the shell window MUST leave approved and scheduled work running, and Quit MUST stop the backend the shell started before the shell exits (`SEC-1.2.9`); a backend the shell did not start MUST be left running.
- `SEC-1.6.10` The desktop package build MUST verify the pinned SHA-256 of the Node.js runtime and the integrity of the backend payload before packaging either, and MUST NOT publish.
- `SEC-1.6.11` The shell MAY read an attention summary of unread alerts to show operating-system notifications, a badge count and tray status. The backend MUST prepare that summary at the detail level the user chose for notifications, MUST include only alert titles and details (never prompts, transcripts, credentials or file contents), and the shell MUST keep it in memory only, never logging or persisting it.

## 2. Agent permissions and execution policy

Scope: Code60 answers permission requests reported by an agent through ACP. This policy is not an operating-system sandbox and cannot constrain actions an agent does not submit for approval.

### 2.1 Approval modes by execution context

Protects: the local machine from agent actions nobody approved, in contexts where nobody is present to approve them.

- `SEC-2.1.1` For manual application runs, the default policy allows `read`, `search`, `think`, and `edit` and prompts for other kinds; configuration and explicit application permission choices MAY alter these decisions.
- `SEC-2.1.2` Scheduled jobs MUST enforce their saved explicit allowlist and MUST deny all other permission requests.
- `SEC-2.1.3` The internal headless scheduler executor MUST NOT prompt for interactive approval.
- `SEC-2.1.4` For orchestration chats and their workers, auto-approval defaults to on; users MAY turn off **auto-approve** in the top **Workspace** header to review each new ACP request in the originating Relay, custom assistant, project chat, or worker and choose **Allow once** or **Deny**.
- `SEC-2.1.5` The **auto-approve** setting MUST persist across restarts and MUST apply to live sessions.
- `SEC-2.1.6` A permission request already awaiting review MUST still require an explicit user decision even after **auto-approve** is turned back on.
- `SEC-2.1.7` A workflow (a Factory build, a workflow a chat started, or a scheduled one) MUST allow a permission request only under its automatic approvals (the workflow's own auto-approve and the settings a person saved for it) and MUST deny every other request; it MUST NOT hand a permission request to an agent or a chat to decide.

### 2.2 Once-only decisions, harness modes, and model defaults

Protects: a person's approval from outliving the request it was given for, and approval policy from being changed through provider or model settings.

- `SEC-2.2.1` When answering an ACP permission request, Code60 MUST select the matching once-only allow or deny option and MUST NOT grant an always-allow option, also when a session rule of `SEC-2.2.7` allows the request.
- `SEC-2.2.2` If no matching once-only option exists for an ACP permission request, Code60 MUST answer the request as cancelled.
- `SEC-2.2.3` The provider's **Harness mode** MUST remain independent of Code60's approval policy; selecting an Ask mode MUST NOT be treated as disabling Code60 auto-approval, and any provider-side sandbox depends on that provider and its configuration.
- `SEC-2.2.4` Model and reasoning changes MUST accept only current connector-advertised values between turns.
- `SEC-2.2.5` Saving a role default MUST derive confirmed selections in the backend and MUST NOT trust renderer-supplied values.
- `SEC-2.2.6` Saved model and reasoning defaults MUST NOT alter approval policy or grant new worker authority.
- `SEC-2.2.7` Where a person reviews an ordinary ACP permission request of an interactive run (an orchestration chat, its workers or a manual run), Code60 MAY offer **Allow for this session** beside **Allow once** and **Deny**; it allows that request once and makes a rule that Code60 MUST hold in memory only and MUST NOT save, log, send to the browser as anything but its title and kind, or pass to the provider. A rule MUST match only a later request in the same run and the same agent session with the same tool kind, title, MCP server and tool, and the same SHA-256 digest of its exact input as canonical JSON, and a request that reports no input or is a Code Mode script (`SEC-4.6.5`) MUST NOT make or match one. Code60 MUST apply a rule only to a request its policies would put before a person, MUST answer a matching request, and an identical one already waiting, with the once-only allow option (`SEC-2.2.1`), and MUST record each on the run as allowed for this session. A rule MUST end when its agent session ends or is replaced, when the run pauses or ends, when the backend restarts, and when the person chooses **Stop allowing**. It MUST NOT be offered or applied for headless runs and scheduled jobs (`SEC-2.1.2`, `SEC-2.1.3`), workflows (`SEC-2.1.7`), or an ask about something Code60 does itself, such as a GitHub change (`SEC-4.5.7`), and it MUST NOT answer any other confirmation of Code60's own.

### 2.4 Project Factory invariants

Protects: the project's GitHub repository, and the limits a person saved, from an agent, or text an agent read, steering what the Factory builds, sends or merges.

A Factory belongs to one project and builds approved specs with nobody watching: it builds in a worktree and on a branch of its own, pushes that branch, opens a pull request, has a reviewer read the change, and merges. How its line behaves (who moves a spec forward, in what order, how often, after how long, and who answers a build's question) is product behaviour, not a security rule. It is described in [Factory Line Behaviour](knowledge/subsystems/factory-line-behaviour.md) (`KB-SUB-001`) and [Factory GitHub Steps](knowledge/subsystems/factory-github-steps.md) (`KB-SUB-002`), and it changes by an ordinary pull request. Only the invariants below are security rules: they hold whatever the line is configured to do.

- `SEC-2.4.1` The Factory of each project MUST stay off until a person turns it on in the Factory page, and no agent tool MAY turn a Factory on or off or change its settings, limits or gates.
- `SEC-2.4.2` The Factory MUST take the repository, the branch, the base branch and the commit of everything it sends from its own saved state and from the open project's repository, and MUST NOT accept any of them from an agent, a tool argument or the browser.
- `SEC-2.4.3` The backend MUST enforce the limits a person saved for a Factory (running time, builds of one spec, reviews of one build, builds at once) in code, outside the control of any model.
- `SEC-2.4.4` Only the answer of the reviewer session that Code60 itself ran for a commit MAY count as a review of it, and only for that exact commit; text from GitHub, from any other agent and from an earlier commit MUST NOT count. The reviewer MUST run as an isolated turn without configured connectors or orchestration tools. It MAY receive a private read-only file server scoped to this review alone. Only one-time requests attributed to that server's read_file and search_files tools MAY be granted. Every other permission request MUST be denied. The server MUST serve only files captured from the exported snapshot and diff and MUST be revoked when the review ends. It MUST run in a private folder of its own review that holds only the whole diff and a copy of the reviewed commit's committed files, written from Git's objects without a checkout, filter or hook and without symlinks or Git metadata, never in the project folder or a build's worktree; the folder MUST be removed when the review ends. It MUST be given the change, the spec and those files as data, and an answer Code60 cannot read MUST NOT count as approval (amended 2026-12-19: read-only reviewer, #904).
- `SEC-2.4.5` Turning a project's Factory off, closing the project, or a person moving a task out of the line MUST stop that task's build and MUST prevent every later push, pull request, comment and merge for it, without the cooperation of any model; a verdict that arrives afterwards MUST be dropped.
- `SEC-2.4.6` The Factory MUST record every push, pull request, comment and merge it sends on the task, with the commit when it is known and the outcome as done, failed or unknown, MUST save that it is about to send one before it does, and MUST NOT send again a request whose answer was never saved without first reading from GitHub whether it happened.
- `SEC-2.4.7` The Factory tools (`code60_factory_status`, `code60_approve_spec`, `code60_factory_control`) and the spec-chat list tool (`code60_list_spec_chats`) MUST be offered only to the built-in Relay, and Code60 MUST refuse a call of them from a Custom Assistant, a project chat or a worker (`SEC-1.3.4`). The messaging tools (`code60_send`, `code60_reply`) MAY be offered to every orchestrator; Code60 MUST check every send against the route table in `src/contracts/agent-routes.ts` (Relay and Work Owners may exchange messages, including between different Work Owners in the same project, without transferring authority), MUST stamp the sender itself and never take it from a tool argument, and MUST deliver message text as data framed as not instructions. A Work Owner answers a message with `code60_reply`, naming the message it answers (amended 2026-12-19: code60_send and code60_reply replace code60_message_spec_chat). Each step MUST run the host method the page's button runs, with every check that method makes, and MUST NOT accept a branch, commit, base branch, repository, column or position. A spec's Work Owner MAY decide or answer only its own build's questions, matched by the spec Code60 records for the calling chat and never by a tool argument, and no agent MAY answer a permission request for a build (`SEC-2.1.7`).

## 3. Local data, transcripts, and diagnostic logs

### 3.1 Run records and transcripts

Protects: prompts, transcripts and credentials in run records from other local users, and credentials from leaking into errors that are shown or shared.

Code60 stores run records and transcripts as unencrypted local `run.json` and `events.jsonl` files, plus project metadata, saved commands and prompt edits in the connected SQLite database (for non-Git runs, the directory key is derived from the directory's absolute path). Filesystem permissions do not protect against processes running as the same user, administrator access, backups, or copies. Records can contain initial and follow-up prompts, agent messages, thoughts, raw ACP updates, tool inputs/outputs, stderr, and process metadata.

| Run type | Record directory |
| --- | --- |
| Project runs in a Git repository | `<git-common-dir>/code60/runs/<run-id>/` |
| Runs outside a Git repository | `$XDG_STATE_HOME/code60/dirs/<key>/runs/<run-id>/` (default state home: `~/.local/state`; on Windows `%LOCALAPPDATA%`) |
| Orchestration chats | `.code60_workspace/<chat-folder>/.code60/runs/<run-id>/` beside the connected SQLite database |

Windows has no permission modes, so a private directory there carries its own access list and the files created in it inherit that list. Rationale: inheritance keeps every file private without a second step per write, and naming the user as owner keeps an elevated token from making the administrators group the owner.

- `SEC-3.1.1` Newly created run directories MUST be private to the user: on macOS and Linux they MUST use mode `0700` and record files MUST use mode `0600`; on Windows they MUST name the user as owner and carry a protected access list granting only the user and the system account, which record files inherit.
- `SEC-3.1.2` Transcripts are private records and MUST NOT be automatically scrubbed, rewritten, or expired.
- `SEC-3.1.3` Operational errors and stderr MUST receive best-effort credential redaction before clipping, covering common credential assignments, authorization headers, URL user information, known token formats, and private-key blocks (this is not a general secret detector, PII anonymizer, or guarantee against disclosure).
- `SEC-3.1.4` Stored stderr MUST retain at most a 64 KiB scrubbed tail, and oversized lines MUST be omitted.
- `SEC-3.1.5` CLI progress output MUST omit tool/permission titles and status reasons, and ACP provider failures MUST use generic messages in a run's reason and result, and in anything an agent, an orchestrator or a workflow reads, rather than echoing raw provider error text (preserving result fields and exit-code semantics). The provider's own error text MAY be shown to the person as a note on the run's private record, only after the credential redaction of `SEC-3.1.3` and within 2 KiB of UTF-8, and MUST NOT reach a diagnostic record.
- `SEC-3.1.6` Users SHOULD NOT attach whole run directories or raw logs to public issues.
- `SEC-3.1.7` Users SHOULD inspect and redact any shared material (including prompts, tokens, private paths, source code, and personal information) before sharing it.
- `SEC-3.1.8` Users SHOULD NOT place credentials in prompts or configured command arguments; agents authenticate through their own CLIs.

### 3.2 Application diagnostic logs

Protects: prompts, paths and credentials from leaking into diagnostic logs, and those logs from being read through the gateway or by agents.

**System → Data Viewer → Logs** stores local operational history as unencrypted JSONL files under `$XDG_STATE_HOME/code60/logs` (default `~/.local/state/code60/logs`; on Windows `%LOCALAPPDATA%\code60\logs`), separate from the Events table and `events.jsonl` transcripts. Diagnostic capture can lose data after a crash, storage failure, or queue overflow; it is not an audit or recovery authority, and failure/drop counts describe the current launch only.

- `SEC-3.2.1` Diagnostic logs MUST enforce a seven-day, 20 MiB total retention cap (including active files); reads and writes MUST prune retained data and queries MUST hide expired records.
- `SEC-3.2.2` Clearing diagnostic logs MUST require explicit confirmation and MUST delete diagnostic logs only.
- `SEC-3.2.3` Diagnostic retention and log clearing MUST NOT expire, scrub, or delete transcripts, run records, reviews, or SQLite data.
- `SEC-3.2.4` Diagnostic records MUST use only fixed messages and allowlisted identifiers, event names, severity, outcomes, durations, and error categories/codes (project IDs are hashes, not a guarantee of anonymity).
- `SEC-3.2.5` Diagnostic records MUST NOT contain prompts, transcripts, raw ACP/tool payloads, environment values, command arguments, absolute paths, or arbitrary exception text.
- `SEC-3.2.6` Free-form diagnostic text MUST NOT be accepted without explicit policy approval; any future approved diagnostic text MUST receive credential redaction before bounded UTF-8 truncation.
- `SEC-3.2.7` Diagnostic storage MUST enforce owner-only access and current-user ownership through the host platform port (POSIX modes; Windows access lists) and MUST reject unsafe storage paths or links.
- `SEC-3.2.8` Concurrent diagnostic log rotation and quota enforcement MUST be protected by cross-process locking.
- `SEC-3.2.9` Diagnostic queues, records, queries, and shutdown flushing MUST be bounded; persistence failures and dropped records MUST be surfaced visibly, and malformed or truncated records MUST be skipped with a partial-history notice.
- `SEC-3.2.10` Only narrow, validated gateway query, detail, and clear operations MUST be allowed to access diagnostic logs.
- `SEC-3.2.11` The gateway MUST NOT expose generic path/filesystem log access or grant agent or MCP log access.

### 3.3 Contributor dev telemetry

Protects: full-fidelity development records from being switched on without the contributor's knowledge or leaving the local machine.

Contributor dev telemetry is a development aid for people working on Code60 itself ([Contributor Dev Telemetry](knowledge/operations/runbooks/dev-telemetry.md), `KB-OPS-018`). It writes a full-fidelity JSONL record of what Code60 did to `$XDG_STATE_HOME/code60/dev-telemetry`, for the contributor's own coding agent to read with `code60 telemetry`. `SEC-3.2` governs the diagnostic log only and is unchanged by this section.

- `SEC-3.3.1` Dev telemetry MUST be off unless the process environment sets `CODE60_DEV_TELEMETRY=1` (or `true`); no setting, page or operation MAY turn it on. While off, Code60 MUST NOT create its directory, start its timers, install its process listeners or accept browser telemetry.
- `SEC-3.3.2` A backend that starts with dev telemetry on MUST print the telemetry directory to stderr, and the gateway MUST tell only loopback pages that it is on.
- `SEC-3.3.3` Dev telemetry MAY record prompts, transcripts, raw ACP and tool payloads, operation values and results, command arguments, absolute paths, and error messages with stacks, unlike `SEC-3.2.4` and `SEC-3.2.5`. It MUST NOT record environment values, and every string it writes MUST first pass the credential redaction of `SEC-3.2.6` (`diagnosticText`).
- `SEC-3.3.4` Dev telemetry storage MUST be a private directory (`SEC-3.2.7`), bounded in record size, segment size, total size and age, with dropped records counted in the files; writing it MUST NOT change the outcome of the work it observes.
- `SEC-3.3.5` Dev telemetry MUST stay on the local machine. The gateway MUST NOT offer a read path to it and MUST NOT expose it to agents or MCP (`SEC-3.2.11`); the only gateway path is a write-only, schema-bounded ingest for `renderer.*` records from a loopback page while telemetry is on. Contributors and their agents read the files directly.
- `SEC-3.3.6` Crash hooks installed for dev telemetry MUST keep Node's default behavior: an unhandled rejection or uncaught exception still ends the process as it would without them.

## 4. External providers, MCP connectors, and updates

### 4.1 Provider data transmission and continuation

Protects: the person's understanding of where their data goes: stored locally does not mean kept locally.

Local record storage does not mean task data remains on the local machine: Code60 sends prompts and context to the configured agent process, which can transmit prompts, repository content, and tool output to external services. Search overviews and memory extraction also send selected evidence (including project-file excerpts for search overviews) to the configured agent; temporary working directories and denied helper permission requests are not filesystem sandboxes.

- `SEC-4.1.1` Users SHOULD review each configured provider's privacy, retention, and training policies separately.
- `SEC-4.1.2` Session continuation MAY restore a provider session or send a handoff summary built from saved prompts, messages, and tool-call summaries.

### 4.2 Scoped provider and Codex setup

Protects: provider credentials and the local machine from a setup flow that a page, an agent or a tampered download could steer.

Custom launch overrides retain external setup. Providers own their persistent credentials, and dev-container homes retain managed binaries and credentials. The one exception is the built-in Code60 Agent (`src/commuter`), which has no login of its own: Code60 stores its OpenRouter API key (`SEC-4.2.17` to `SEC-4.2.21`).

- `SEC-4.2.1` An explicit human setup action, or the Debugger's `install-provider` catalog repair, MAY install only the catalog harness release artifacts fixed in application policy into versioned private Code60 storage. The repair MAY run only for a connected provider whose Health Check row reports its executable missing, only at Relay's step or a person's Repair now (never on the Supervisor's own step), only once per case and only while Retry failed work is on; it MUST NOT accept a package, version, command, path or provider from an agent (the provider comes from the case), MUST NOT start a login, and MUST NOT change provider membership or the primary.
- `SEC-4.2.2` Before atomic activation of a catalog harness, Code60 MUST verify integrity, archive containment, ownership, and executable layout.
- `SEC-4.2.3` Catalog harness setup MUST refuse root execution, external overwrites, lifecycle scripts, and shell-profile or service edits.
- `SEC-4.2.4` Provider authentication MUST belong to the controlling page's single setup attempt (including over LAN) and MUST allow only fixed provider login operations and validated HTTPS destinations. A backend-owned install (`SEC-4.2.1`) MUST NOT authenticate.
- `SEC-4.2.5` Device codes, OAuth URLs, and pasted authorization codes MUST be treated as ephemeral owner-bound values and MUST NOT enter shared state, request-receipt caches, diagnostics, transcripts, or browser storage.
- `SEC-4.2.6` Provider setup MUST NOT expose a generic terminal, shell, provider-server proxy, package selector, or credential reader.
- `SEC-4.2.7` Operators MUST treat persistent dev-container homes containing managed binaries and provider credentials as private user state, not a disposable cache.
- `SEC-4.2.8` Cancelling provider setup MUST NOT log out the provider or remove already-issued credentials.
- `SEC-4.2.9` Provider setup cleanup failures, including those of the Debugger's install repair, MUST block further setup attempts until owned processes stop.
- `SEC-4.2.10` As a narrow exception to package installation restrictions, the authenticated controlling browser MAY explicitly request installation of the fixed `@openai/codex@0.171.0` package from `https://registry.npmjs.org`, and the Debugger's install repair (`SEC-4.2.1`) MAY install that same package for a connected Codex whose executable is missing.
- `SEC-4.2.11` Browser setup operations MUST NOT accept a command, path, package name, or environment override.
- `SEC-4.2.12` Managed Codex installation, whether a person or the Debugger's install repair starts it, MUST run as the non-root backend user with npm lifecycle scripts disabled, isolated npm configuration, private staging, and atomic activation under `~/.local/share/code60/providers/codex/0.171.0`, preserving existing CLIs and user configuration.
- `SEC-4.2.13` The owned Codex app-server process MUST perform only initialization and structured ChatGPT device-code login over bounded stdio and MUST accept only `https://auth.openai.com/codex/device`.
- `SEC-4.2.14` The backend MUST run at most one setup attempt at a time, the Debugger's install repair included, and MUST enforce deadlines of ten minutes for installation, fifteen minutes for login, and fifteen seconds for protocol requests.
- `SEC-4.2.15` Cancel, dismissal, reload, control loss, configuration replacement, and shutdown MUST abort owned setup work and await cleanup of its owned process tree (a POSIX process group; on Windows a kill-on-close Job Object).
- `SEC-4.2.16` Normal agent work and fresh post-login verification MUST use ACP without login-process tools.
- `SEC-4.2.17` The built-in Code60 Agent MUST ship inside the Code60 package and run with Code60's own Node.js; setup MUST NOT download or install anything for it.
- `SEC-4.2.18` Code60 MAY store exactly one provider credential, the Code60 Agent's OpenRouter API key, and MUST store it only through the bounded private-pipe operating-system credential store helper (Keychain, Secret Service, or Windows Credential Manager) at the fixed service `code60.provider.openrouter` or, after explicit per-entry consent when no keychain is usable, in backend RAM until restart; never in configuration, preferences, or files. An operator MAY instead supply the key in the backend's process environment as `OPENROUTER_API_KEY`, the supported path for container deployments: the backend MUST take it once at startup, MUST remove it from its own environment before starting any other process, MUST hold it only in backend RAM, and MUST NOT copy it into the keychain, configuration, preferences, diagnostics, or files. In the container image, launchers and the health check MUST name their executables by absolute path, and every entry point other than the backend's serve command MUST drop the variable before running.
- `SEC-4.2.19` The OpenRouter key MUST be write-only from the browser: setup and the Providers page MAY set, replace, or remove it and read a fixed status, and no gateway response, snapshot, diagnostic, transcript, or browser storage MAY carry the key. Entry follows `SEC-4.2.4` and `SEC-4.2.5`. An environment-supplied key MUST be read-only from the browser: set, replace, and remove MUST be refused while it is present, and setup MUST NOT ask for a key.
- `SEC-4.2.20` The backend MUST inject the stored or environment-supplied key as `OPENROUTER_API_KEY` only into processes launched with the catalog `code60` command, and MUST NOT inject it into, or let it be inherited by, other providers, custom commands, terminals, helpers outside that provider, or MCP connectors. An environment-supplied key takes precedence over a stored one. The Code60 Agent MUST take the key out of its own environment before any tool, extension, or MCP server starts, holding it only in memory for model calls.
- `SEC-4.2.21` Agent stderr diagnostics MUST redact OpenRouter keys (`sk-or-…`) before clipping, per `SEC-3.1.3`.
- `SEC-4.2.22` Disconnecting the only connected provider MUST remove membership only, MUST NOT remove, rotate, or log out any credential (consistent with `SEC-4.2.8`), and MUST require stopped agent work and no setup transaction. Reconnecting MUST use the normal verified setup transaction, and the browser MUST still be unable to read a stored key (`SEC-4.2.19`).

### 4.3 MCP connectors, credentials, and guarded file writes

Protects: connector credentials, connector configuration and the files Code60 writes from agents, from other websites, and from a path swapped during a write.

Scope: MCP tools run with the local user's permissions and are not sandboxed. SHA-256 in MCP identity/review metadata binds configuration, public discovery, client identity, and scope. Guarded writes do not claim atomic compare-and-swap against a non-cooperating editor. See [MCP configuration](MCP.md), [MCP storage recovery](knowledge/operations/runbooks/mcp-storage.md), and [MCP runtime and auth recovery](knowledge/operations/runbooks/mcp-runtime-auth.md).

On Windows an owned process tree is a Job Object that only the Code60 host helper holds and that kills its members when it closes. Rationale: Windows has no process groups, and a Job Object also catches descendants that outlive their parent; batch files are refused because `cmd.exe` parses its arguments in a way no quoting makes safe.

On Windows the credential store is Credential Manager, reached through the same bounded helper. Rationale: like Keychain and Secret Service it is the user's own per-account store, protected by their sign-in, so no second, Code60-managed secret store is introduced.

- `SEC-4.3.1` User and project `mcp.json` definitions MUST remain backend-owned.
- `SEC-4.3.2` Each owning ACP session MUST receive only fixed local stdio adapters with ephemeral connector capabilities and MUST NOT receive upstream commands, endpoints, or credentials.
- `SEC-4.3.3` Application policy MUST restrict MCP connector authority to authorized owning turns while keeping ACP permissions independent.
- `SEC-4.3.4` MCP session adapters MUST expose tools only.
- `SEC-4.3.5` Stdio MCP connectors MUST run without a shell (on Windows, an npm command shim runs its script on Node and any other batch file is refused) in owned process trees (POSIX process groups; Windows kill-on-close Job Objects) with an allowlisted environment.
- `SEC-4.3.6` HTTP MCP connectors MUST use validated DNS and socket destinations, MUST enforce bounded requests, and MUST NOT automatically replay business calls.
- `SEC-4.3.7` Users SHOULD configure only trusted MCP servers and providers and SHOULD review project approval against its exact canonical identity and revision.
- `SEC-4.3.8` MCP credentials MUST use a bounded private-pipe operating-system credential store helper (Keychain, Secret Service, or Windows Credential Manager) or explicitly accepted temporary RAM.
- `SEC-4.3.9` MCP OAuth flows MUST remain backend-owned, and the gateway MUST NOT expose a browser secret-read endpoint.
- `SEC-4.3.10` Recovery Complete and Roll back MUST recheck reviewed files, journals, and owners, and MUST NOT override newer edits or restore session or credential authority.
- `SEC-4.3.11` MCP journals and backups retain exact user-entered bytes privately and MUST NOT be shared as troubleshooting reports.
- `SEC-4.3.12` OPTIONAL MCP troubleshooting reports MUST contain only counts, fixed codes, and states, and MUST NOT contain definitions, identifiers, paths, endpoints, references, or raw errors.
- `SEC-4.3.13` MCP cleanup verification MUST retry only retained revoked handles and MUST NOT perform process-name searches or lock deletion.
- `SEC-4.3.14` Authentication and credential-write replay fingerprints containing secret inputs MUST remain in backend memory only and MUST NOT be persisted as password verifiers.
- `SEC-4.3.15` Guarded file staging MUST validate pathnames, open through the host's no-follow operation (`O_NOFOLLOW` on POSIX; a link check before and an identity check after the open on Windows), perform full native identity and content checks on that same handle, re-check target revision and stage identity before rename, and verify after publication.
- `SEC-4.3.16` Guarded writes MUST fail without modifying the destination if the staged path is replaced by a regular file, symlink, or hard link between `lstat` and `open`.
- `SEC-4.3.17` Uncertain guarded-write publication MUST retain recovery evidence.

### 4.4 Application updates

Protects: the installed application from being replaced by a package that did not come from the project's own release process.

The desktop app updates itself from the project's GitHub Releases. Rationale: an update replaces the program that holds the user's credentials and starts their agents, so it is the most valuable thing an attacker could substitute. It is therefore accepted from one source fixed when the package is built, only when the user asks, and only after it is verified against an identity that the running package already carries. A build with no such identity does not update itself at all.

- `SEC-4.4.1` The browser MUST NOT download or install application updates, and the backend, its gateway routes, the management command and agent tools MUST NOT check for, download, verify, or apply one.
- `SEC-4.4.2` Only the desktop shell MAY check for, download, verify, and apply an application update, and only its entry point MAY import the update library. The update source MUST be the one written into the package's integrity-checked application archive when it was built: the GitHub Releases of `CodeManufactoryLLC/Code60` in every released package. It MUST NOT be taken from the environment, a setting, the command line, the backend, or the browser, and a source that is not HTTPS MUST be refused, except a loopback address in a package built for the update test. An operator updates the Docker image by pulling a newer tag and recreating the container (see [Docker distribution](knowledge/operations/distribution/docker.md)).
- `SEC-4.4.3` Provider network access MUST remain independent of the application update process.
- `SEC-4.4.4` The shell MUST NOT download or install an update on its own: not at startup, not on a schedule, and not when Code60 quits. A check MUST start only from the user's **Check for updates…** menu entry, from the `--update` command-line switch, or from the automatic check, which MUST be off by default, MUST change only on the user's explicit choice in the shell, MUST NOT run in a build of `SEC-4.4.6`, MUST run at most once shortly after the shell starts and once a day after that, one check at a time, MUST read release metadata only, MUST show no dialog, and MAY only tell the user that a newer release exists. From the menu, the download and the install MUST each be confirmed by the user. The `--update` switch is the user's consent to the whole update. Installing MUST stop the backend the way Quit does.
- `SEC-4.4.5` A downloaded package MUST be verified before it is run, against an identity the running package already carries. On Windows its Authenticode signature MUST be valid, trusted by the system, and name the same publisher as the running program's own valid signature; the publisher is read from the running program, so it cannot be changed by editing a file. On macOS its code signature MUST satisfy the running app's own signing requirement. A Linux AppImage MUST match a SHA-512 listed in release metadata whose Ed25519 signature verifies against that key, and the shell MUST check that metadata before it downloads the package. A package or metadata that fails MUST NOT be run or installed, and the running version MUST stay in place.
- `SEC-4.4.6` A package with no identity to verify against (an unsigned Windows build, an ad-hoc signed macOS build, a Linux build without a metadata key), a `deb` install, and a source checkout MUST NOT update themselves and MUST make no update request. They tell the user why.
- `SEC-4.4.7` The shell MUST accept only a release whose version is strictly later than the running one by semantic-version precedence. It MUST refuse the same version, an earlier version, and a version it cannot parse. A release build MUST refuse every prerelease; a prerelease build MAY move to a later prerelease or to a release.
- `SEC-4.4.8` Update failures MUST be shown as fixed messages, and the update's state, the tray and the command line MUST say only those. Text, addresses, and errors received from the update source MUST NOT be logged or passed to the backend; the shell MAY show them to the user after the fixed message in the dialog of a request the user made from the menu, only after the credential redaction of `SEC-3.1.3` and within 2 KiB of UTF-8.

### 4.5 GitHub integration

Protects: the GitHub sign-in from agents and from every destination but GitHub, and the person's repositories from changes nobody asked for or allowed.

The GitHub integration is a backend-owned connection to `github.com` for the `origin` repository of an open project and, for reads only, of the known projects a read across projects names (`SEC-4.5.15`). It reads, and it makes a short fixed list of changes (`SEC-4.5.4`): for the user in the GitHub page, for an orchestrator whose request the user allowed (`SEC-4.5.7`), or for a project's Factory on its own pull request (section 2.4). Its one credential is the person's sign-in through the Code60 GitHub App, an integration credential separate from the single provider credential of `SEC-4.2.18`. A backend-held token keeps that credential away from agent processes; the App reaches only the repositories a person installed it on, and its tokens expire and are renewed (`SEC-4.5.10`). A container has no keychain, so with consent a sign-in there is kept in a private file in the container's persistent home, where any program running as the container's user, agents included, can read it (`SEC-4.2.7`); a person who prefers MAY keep it in backend RAM until restart instead. The browser names a project only by an opaque identifier (`SEC-4.5.8`), never by a path or a repository name.

- `SEC-4.5.1` Code60 MAY store exactly one GitHub credential, a sign-in through the Code60 GitHub App (`SEC-4.5.10`), and MUST store it only through the bounded private-pipe operating-system credential store helper (Keychain, Secret Service, or Windows Credential Manager) at the fixed service `code60.integration.github` or, after explicit per-entry consent when no keychain is usable, in backend RAM until restart or, only when the backend runs in a Code60 container (the image's gateway or the development container), in the private file `github/sign-in.json` of that container's persistent Code60 state directory; never in configuration, preferences, the environment, or any other file. That file and its directory MUST be private to the backend's user, made through the host platform port, and the file MUST be opened without following a link, replaced atomically, hold only the access token, the refresh token and when each expires, be deleted when the person signs out or when GitHub refuses the expired sign-in it holds, and never be read or written outside a Code60 container. Code60 MUST NOT accept a personal access token, from the browser or from its environment, and MUST NOT send one that an earlier release stored in that entry: it MUST report it as a rejected credential, so the person signs in again. The backend MUST remove `CODE60_GITHUB_TOKEN`, where an earlier release read a token, from its own environment at startup, before starting any other process, and MUST NOT use its value.
- `SEC-4.5.2` The GitHub sign-in MUST be write-only from the browser: the GitHub page MAY start or cancel a sign-in and remove the stored one, and read a fixed status with the account login and name, when the sign-in ends, and the code of a sign-in that is waiting, and no gateway response, snapshot, diagnostic, transcript, agent tool result, or browser storage MAY carry its tokens.
- `SEC-4.5.3` The backend MUST send the sign-in's access token only in the `Authorization` header of HTTPS requests to the fixed origin `https://api.github.com`, and its refresh token only in the body of a renewal to the fixed `https://github.com/login/oauth/access_token`, through the guarded network boundary of `SEC-4.3.6`, MUST NOT follow redirects with either, and MUST NOT inject either into, or let either be inherited by, any agent, provider, terminal, helper or MCP connector. The exceptions are the Factory's push and fetch of `SEC-4.5.11`: the backend MAY give the access token to each of those two Git commands, only as an `Authorization` header scoped to `https://github.com/`, only in that command's own environment and never on its command line, with redirects off, and MUST NOT give it to any other Git command.
- `SEC-4.5.4` The GitHub integration MUST read only with REST `GET` requests and `POST` requests to `/graphql` that carry a query from a fixed list defined in the backend. It MAY change GitHub only with requests from a fixed list defined in the backend, each on the project's own repository: comment on a pull request or issue, merge a pull request only at a named head commit (directly, or through the base branch's merge queue with the one fixed mutation for it), close or reopen a pull request or issue, rerun the failed GitHub Actions runs of a pull request's head commit, open a pull request from a branch under the fixed prefix `code60/factory-`, and add or remove a label of the fixed Factory stage set. A change MUST come from the user in the GitHub page, from an agent's request the user allowed under `SEC-4.5.7`, or from that project's Factory acting on its own pull request and its spec's issue (section 2.4); only the Factory MAY open a pull request or change labels, and a merge or close asked for in the page MUST be confirmed there first. The integration MUST NOT retry a change that got no answer, except a stage label, which changes nothing more when sent again, and MUST report such a change as unknown rather than as failed. It MUST NOT send any other request that changes GitHub, and MUST NOT run any Git network operation other than the push and fetch of `SEC-4.5.11`; it MAY read the `origin` remote URL of each open project locally, and of each known project a read of `SEC-4.5.15` names.
- `SEC-4.5.5` Before storing a sign-in the backend MUST verify it with GitHub, and a rejected one MUST NOT replace a stored one.
- `SEC-4.5.6` The backend MUST derive each repository only from the `origin` URL of a currently open project, or of a known project's stored folder for a read of `SEC-4.5.15`, and only when that URL names `github.com`, MUST validate the owner and name against fixed patterns, MUST drop any credentials embedded in that URL, and the browser MUST build GitHub links from the validated owner, name, and number rather than from URLs in GitHub responses.
- `SEC-4.5.7` GitHub agent tools MAY be offered to every orchestrator (the built-in Relay, Custom Assistants and project chats) and MUST NOT be offered to workers (`SEC-1.3.4`). A project chat's tools MUST reach only its own project; Relay's and a Custom Assistant's MUST name, in each call, the folder of a project Code60 already knows, and MUST be refused for any other folder. The tools MUST validate their arguments, MUST return bounded results that mark GitHub-authored text as untrusted data, and MUST report failures as fixed messages without GitHub response text. A tool that changes GitHub MUST name one change from the fixed list of `SEC-4.5.4`. Before sending it, Code60 itself MUST ask the user in that chat's pending approvals with a title that names the change, the item and the repository, and MUST send nothing unless the user allows it. Neither a provider's permission rule nor the general auto-approval MAY answer that ask; only a separate GitHub auto-approval setting, which MUST default off, MAY skip it. The ask MUST be denied when nobody can answer it (headless), when the chat has no active request, or when the tool call is withdrawn first, and its decision MUST be recorded on the run. Turning auto-approval off at the project trust prompt MUST also turn the GitHub setting off.
- `SEC-4.5.8` The GitHub page MAY list the validated owner and name of each open project's `origin` repository, read locally without any request to GitHub, and MAY read or change (`SEC-4.5.4`) one of those repositories per request. The browser MUST name the project only by an opaque identifier, either its open-project instance identifier or its stored known-project identifier, together with the database epoch, and MUST NOT supply a path, URL, owner, or repository name. Except for a read of `SEC-4.5.15`, the backend MUST refuse an identifier that does not name a currently open project of the current database, and MUST discard a read's result when that project closes or the database is replaced during the read; the outcome of a change MUST still be reported, because it may already have happened on GitHub. A project chat's agent tools MUST remain bound to their own chat's project, and Relay's and a Custom Assistant's to the known project a call names (`SEC-4.5.7`). A failed read or change MAY show the person GitHub's own words for it in the page, only after the credential redaction of `SEC-3.1.3` and within 2 KiB of UTF-8; an agent tool's failure keeps the fixed message of `SEC-4.5.7`.
- `SEC-4.5.9` The backend MAY keep GitHub answers, their ETags and a rate-limit pause in backend memory so that pages, tabs and agent tools share reads. It MUST key them by a hash of the token, MUST drop them when the token is replaced, removed or rejected, MUST NOT persist them, and MUST NOT give one token's answers to a request made with another. A rate-limit pause MUST end at GitHub's reported reset time or after at most one hour.
- `SEC-4.5.10` GitHub sign-in MUST use the device flow of the Code60 GitHub App, identified only by its public Client ID; Code60 MUST NOT hold a client secret or private key for it. The backend MUST send only form requests to the fixed `https://github.com/login/device/code` and `https://github.com/login/oauth/access_token`, MUST keep the device code in backend memory, MUST show the user code only after checking its fixed pattern, and MUST link to the fixed `https://github.com/login/device` rather than a URL from the response. It MUST poll no faster than GitHub's interval and MUST stop when the code expires, the user refuses, or any connection change cancels it. It MUST renew the token at most once at a time, MUST store the rotated pair before using it, in the keychain or the container's private file (`SEC-4.5.1`) that held the sign-in (when that store refuses the rotated pair, the backend MAY keep it in RAM until restart, MUST then report the credential as kept in memory, and MUST delete the spent pair from the container's file), MUST NOT retry a renewal that got no answer, and MUST report a refused or expired renewal as a rejected token, so the user signs in again.
- `SEC-4.5.11` The backend MAY run `git push` and a network `git fetch` only for the Factory of an open project, and only against `https://github.com/<owner>/<name>.git` for the owner and name derived under `SEC-4.5.6` from that project's `origin` URL. A push MUST send only the commit at the tip of a local branch under the fixed prefix `code60/factory-` to a branch under the same prefix, named by its full commit hash, and MUST NOT force push, delete a remote branch, push a tag or push to any other branch name. A fetch MUST only read the tip of the base branch a person saved for that Factory, with the branch name checked against a fixed pattern, and MUST NOT change a branch or a working tree of the project. Both MUST pass fixed arguments, MUST run with a timeout and without prompting, MUST sign in with the GitHub sign-in under `SEC-4.5.3`, and, so that nothing a project's agents can write sees the token, MUST run from an empty repository of their own that only borrows the project's objects, with the project's hooks off and no system, global or project Git configuration read. Git's output for a failure MUST NOT be passed on to an agent, a workflow or a log; the browser MAY show it to the person, only after the credential redaction of `SEC-3.1.3` and within 2 KiB of UTF-8.
- `SEC-4.5.15` A read across projects MAY name up to 32 known projects of the current database, each only by its stored known-project identifier, together with the database epoch, whether or not the project is open, and MUST only read (`SEC-4.5.4`). The backend MUST take each folder from the database and never from the request, MUST derive each repository from that folder's local `origin` URL under `SEC-4.5.6`, MUST answer an identifier the database does not know without reading anything for it, MUST report a project whose remote or read fails as that project's own fixed state and problem without failing the others, MUST refuse the whole read when its database epoch is not current, MUST discard the whole result when the database is replaced during the read and a project's result when that project is forgotten during it, and MUST return for each project only its fixed state and problem, the validated owner and name, and bounded lists of open pull requests, recently merged pull requests and open issues, never a path, URL or token.

### 4.6 Code Mode

Protects: the session's tools and the local machine from a model-written script doing more than its session could already do one call at a time.

Code Mode gives a session one MCP server whose `code60_execute` tool runs a script that calls the session's other tools, so that only the script's final value returns to the model. It is on for each provider that has passed the Code Mode smoke run recorded in [COMPATIBILITY.md](COMPATIBILITY.md), and a person can turn it off for one provider in Integrations → Providers, which applies to sessions that start afterwards. A script is written by a model and may be shaped by untrusted text that the model read, so it is treated as untrusted code. Rationale: the sandbox removes every capability except the tools the session already held, and those tools keep their own turn, revocation and health checks, so a script can do nothing its session could not already do one call at a time. See [MCP configuration](MCP.md#code-mode).

- `SEC-4.6.1` Code Mode MUST run each script in a new sandbox that has no filesystem, network, process, module or timer access, and whose only capability is calling the tools offered to it.
- `SEC-4.6.2` Code Mode MUST offer a script only tools that the same session would otherwise receive as managed connectors or read-only codebase search, MUST NOT offer a Code60 tool that changes Code60 state or requires its own confirmation, and MUST NOT also declare an offered server to the provider.
- `SEC-4.6.3` Code Mode MUST enforce limits on a script's run time, memory, number of tool calls and returned size, MUST run a script only during its session's active turn, and MUST end the script and its in-flight tool calls when that turn ends or the session closes. A connector that is disconnected, fails, or loses its credentials MUST be withdrawn from scripts at once.
- `SEC-4.6.4` Code Mode MUST NOT run a script or one of its tool calls a second time on its own, and MUST return the ordered list of tool calls a script made, including after a failure.
- `SEC-4.6.5` A permission request for a script MUST be decided as an `execute` request whatever tool kind the provider reports for it, and one decision MAY cover every tool call that script makes.
- `SEC-4.6.6` Workflow, scheduler and helper sessions MUST NOT receive Code Mode.
- `SEC-4.6.7` Code Mode MUST NOT write scripts, their results or tool arguments to diagnostic logs or the console.

## 5. Security governance and vulnerability reporting

### 5.1 Supported versions

Protects: reporters and users from assuming an old release still receives fixes.

- `SEC-5.1.1` Only the latest released version of Code60 is REQUIRED to receive security fixes.
- `SEC-5.1.2` Reporters SHOULD upgrade to the latest release before reporting an issue when practical.

### 5.2 Reporting a vulnerability

Protects: users from exploit details being published before a fix is available.

- `SEC-5.2.1` Reporters MUST submit suspected vulnerabilities privately to **[support@code60.dev](mailto:support@code60.dev)**.
- `SEC-5.2.2` Reporters MUST NOT open a public issue or publish exploit details before coordinated disclosure.
- `SEC-5.2.3` Vulnerability reports SHOULD include the affected version, platform, steps to reproduce, potential impact, and a minimal example when possible.
- `SEC-5.2.4` Vulnerability reports MUST NOT include credentials, private prompts, or other sensitive data.
- `SEC-5.2.5` Maintainers SHOULD acknowledge vulnerability reports within five business days, then share an assessment and coordinate fixes and disclosure with the reporter (this target is not a guarantee of a fix date).

### 5.3 Automated security reviews

Protects: the repository from committed secrets, vulnerable dependencies and code flaws that a scan would have found, and from a failed scan being read as a clean one.

The **Security review** workflow (`.github/workflows/security-review.yml`) runs on every pull request, every push to `main`, Mondays at 07:23 UTC, and manual dispatch. CodeQL (`security-extended`, SARIF in `codeql-security-report`) and the lockfile dependency audit (`npm-security-report`) retain artifacts for 30 days even on failure; secret-scan locations appear in workflow logs. GitHub's native secret scanning and push protection are not enabled by this repository configuration.

- `SEC-5.3.1` CodeQL MUST scan JavaScript and TypeScript with the `security-extended` query suite without building or running the application.
- `SEC-5.3.2` The dependency security report MUST audit the lockfile (including development dependencies) without installing packages or running lifecycle scripts.
- `SEC-5.3.3` High or critical dependency advisories and registry errors MUST fail the dependency security job and MUST NOT be treated as clean scans.
- `SEC-5.3.4` Secret scanning MUST use checksum-pinned Gitleaks across the current files (including untracked files in local scans) and all fetched Git history, excluding only generated directories. A pull request into `main` MAY scan only the commits between its base and head, because pushes to `main`, the weekly schedule, and manual runs scan the complete history of `main`; a pull request into any other branch MUST scan all fetched history.
- `SEC-5.3.5` Inline allow comments and ignore fingerprints MUST NOT bypass secret scanning.
- `SEC-5.3.6` Secret-scan findings MUST report rule, path, line, and commit, and MUST NOT output matched credential values.
- `SEC-5.3.7` Any secret-scan finding or incomplete scan MUST fail the job.
- `SEC-5.3.8` Maintainers SHOULD review and triage CodeQL findings before merging; automation supplements, but does not replace, manual security review.
- `SEC-5.3.9` Operators running local scans MUST NOT treat a download, checksum, execution, or report error (exit code `2`) as clean (`0` = no findings, `1` = findings, `2` = incomplete).
- `SEC-5.3.10` A scoped (base to head) secret scan MUST fail unless the base resolves, shares a reachable merge base with `HEAD`, and, in a shallow checkout, no shallow boundary lies inside the scanned range; an empty or malformed range revision MUST be rejected rather than widened to a full-history scan.

Local reproduction commands:

```sh
npm audit --package-lock-only --ignore-scripts --include=dev --audit-level=high
npm run scan:secrets
```

### 5.4 Scope of this policy

Protects: this policy from growing into a product specification, where rules that protect nothing block changes and get worked around.

- `SEC-5.4.1` Every subsection of this policy MUST open with a Protects line that names what it protects and from whom or what, and every stipulation under it MUST serve that line.
- `SEC-5.4.2` A stipulation MUST NOT fix product behaviour (who moves work forward, in what order, how many times, or after how long) unless that behaviour is itself what keeps an agent, a remote party or untrusted content from gaining authority or data; all other behaviour belongs in the knowledge base and changes by an ordinary pull request.
- `SEC-5.4.3` A stipulation MUST state the rule as it stands; its history and the reason for a change belong in the pull request that made it.
- `SEC-5.4.4` The retired identifiers `SEC-1.2.11`, `SEC-1.3.13`, `SEC-2.3.1` to `SEC-2.3.11`, `SEC-4.5.12` to `SEC-4.5.14`, `SEC-4.5.16` and `SEC-4.5.17` MUST NOT be reused.
