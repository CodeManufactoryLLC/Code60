# Security Policy

Code60 runs coding agents on the local machine. Its browser safeguards protect the application interface; they do not sandbox the agents launched by the user. For quick answers on auto-approval, sandboxing, and secret handling, see the [Permissions and Sandboxing FAQ](knowledge/reference/faq/permissions-and-sandboxing.md) and [Security Measures and Secrets FAQ](knowledge/reference/faq/security-and-secrets.md).

> The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119), as mandated by [CONSTITUTION.md](CONSTITUTION.md). Each normative stipulation appears on its own line with a unique identifier (`SEC-<section>.<subsection>.<number>`).

## Contents

1. [Runtime safeguards and trust boundaries](#1-runtime-safeguards-and-trust-boundaries)
2. [Agent permissions and execution policy](#2-agent-permissions-and-execution-policy)
3. [Local data, transcripts, and diagnostic logs](#3-local-data-transcripts-and-diagnostic-logs)
4. [External providers, MCP connectors, and updates](#4-external-providers-mcp-connectors-and-updates) (including the GitHub integration, `SEC-4.5.*`, and Code Mode, `SEC-4.6.*`)
5. [Security governance and vulnerability reporting](#5-security-governance-and-vulnerability-reporting)

## 1. Runtime safeguards and trust boundaries

### 1.1 Authenticated browser interface

- `SEC-1.1.1` By default, the Node backend MUST bind only to `127.0.0.1` on an ephemeral port and serve bundled assets.
- `SEC-1.1.2` When local pairing is off, a same-origin JSON handshake MAY create a tab session without a code, allowing any browser on the local computer to connect without private filesystem access.
- `SEC-1.1.3` Operators MAY run `code60 pairing on` to require a short-lived, single-use pairing code for local browser connections, and MAY run `code60 pairing off` to restore direct entry.
- `SEC-1.1.4` Browser session tokens MUST remain in session storage and MUST NOT enter a URL or cookie.
- `SEC-1.1.5` API and event requests MUST authenticate using explicit request headers.
- `SEC-1.1.6` The gateway MUST enforce Host/Origin checks and same-origin JSON mutation checks to reject cross-site requests.
- `SEC-1.1.7` A Content Security Policy (CSP) MUST limit executable content to bundled assets.

### 1.2 Validated application requests and local management

- `SEC-1.2.1` The gateway MUST validate all inputs against a fixed operation map and MUST verify workspace and run ownership.
- `SEC-1.2.2` The gateway MUST allow only one controlling browser to perform mutations at a time.
- `SEC-1.2.3` Control takeover MUST be explicit and MUST revoke pending page decisions.
- `SEC-1.2.4` Host file selection MUST use opaque IDs scoped to locally configured roots.
- `SEC-1.2.5` The gateway MUST NOT expose any generic shell or filesystem RPC.
- `SEC-1.2.6` Private filesystem metadata MUST authenticate the management CLI separately from browsers.
- `SEC-1.2.7` Code60 MUST NOT install, register, start, or stop an operating-system service; the backend runs only while its own process, container, or desktop shell runs, and the only login-time registration permitted is the opt-in login item of `SEC-1.6.7` (amended 2026-12-01: the `launchd` and `systemd` login services were removed).
- `SEC-1.2.8` Pairing policy changes MUST be executed as local management actions and MUST revoke active browser sessions without cancelling approved work.
- `SEC-1.2.9` Closing a browser tab MUST preserve approved execution, whereas stopping the backend MUST stop application and scheduler work together.
- `SEC-1.2.10` Backend restart MUST restore persisted evidence without replaying uncertain work or approvals.
- `SEC-1.2.11` The Clone Code60 contributor tool MUST run only in a Code60 container runtime, MUST use the fixed Code60 repository URL, fixed `code60` directory name and a backend-selected workspace root with no browser-supplied remote, path or Git arguments, MUST require human confirmation, MUST NOT overwrite an existing destination, and MUST report failures with fixed messages instead of Git output.

### 1.3 Scoped local agent controls and non-sandbox limits

Non-sandbox boundary: these safeguards do not sandbox agent processes. Agents run with the local user's operating-system permissions. A Git worktree separates repository changes, not filesystem or network access; without a Git repository containing an initial commit, agents work directly in the selected directory and parallel runs can overwrite each other's changes. Prompts, repository content, agent responses, and tool output can be malicious or misleading, and behavioral instructions such as the Operating Contract are not security boundaries. See [ARCHITECTURE.md](ARCHITECTURE.md) for system architecture and module boundaries.

- `SEC-1.3.1` The orchestration MCP sidecar MUST connect only to a token-authenticated gateway bound to `127.0.0.1`.
- `SEC-1.3.2` Orchestration MCP requests MUST enforce size and time limits.
- `SEC-1.3.3` Worker mutations MUST enforce current chat and project scope and ownership.
- `SEC-1.3.4` Worker agents MUST NOT receive the Code60 orchestration MCP server.
- `SEC-1.3.5` Newly created run directories and files MUST use restrictive filesystem permissions (see [3.1 Run records and transcripts](#31-run-records-and-transcripts)).
- `SEC-1.3.6` Users SHOULD read these non-sandbox limitations before granting an agent access to sensitive repositories.
- `SEC-1.3.7` Users SHOULD review agent changes themselves; a `finished` run indicates only that the agent ended its turn normally, not that its changes were verified.
- `SEC-1.3.8` Incident tools (`code60_incident_*`) MUST be offered only to the built-in Relay, never to Custom Assistants, project chats or workers. They MUST run only the catalog repair Code60 itself selected for a case, under the same Maintenance switches and hourly budget, and MUST NOT accept an action, command, path or target from the agent. Incident briefs and tool results MUST carry only fixed codes, counts and redacted summaries; a question Relay writes for a person MUST be length-limited and credential-redacted before it is stored or shown.
- `SEC-1.3.9` A Relay turn that Code60 starts for an incident MUST be limited per incident and per day, MUST be switchable off by the person, MUST NOT start while a person's Stop or Stop all is in effect, MUST yield to human requests and worker updates, and MUST NOT be queued or delivered twice. Such a turn MUST NOT grant worker, plan or task authority.
- `SEC-1.3.10` Explicit memory tools (`code60_search_memories`, `code60_list_memories`, `code60_read_memory`, `code60_memory_status`, `code60_remember`, `code60_update_memory`, `code60_promote_memory`, `code60_forget_memory`) MUST be offered only to the built-in Relay, Custom Assistants and project chats, never to workers. Their scope MUST be derived from the calling conversation's live memory runtime and MUST NOT be accepted from the agent: a call MUST reach only that conversation's records, its project's records and global records. Agent-supplied text MUST be credential-scrubbed and length-bounded before storage, MUST be stored as `agent-reported`, and its synthetic source MUST be suppressed from capture so it cannot re-enter automatic extraction. Promotion to global and forgetting MUST pass through the confirmation port. A pinned record MUST NOT be forgotten on an agent's behalf, and an agent MUST NOT change whether a record is pinned; both MUST be enforced in storage, not only in a tool handler. Memory On/Off, retention policy, reindexing and whole-scope forgetting MUST remain human-only, and every memory write tool MUST refuse while Memory is Off.
- `SEC-1.3.11` Timer tools (`code60_set_timer`, `code60_list_timers`, `code60_cancel_timer`) MUST be offered only to project chats, never to Relay, Custom Assistants or workers, and MUST reach only the calling chat's own timers. A wake-up MUST start no turn while the chat runs a turn or while the person has stopped or cancelled it, and MUST wait for the person's next message instead; a repeating timer MUST merge wake-ups it missed rather than queue them. Each turn a wake-up starts MUST run under the chat's ordinary permissions, and stopping the backend MUST end every timer (`SEC-1.2.9`).

### 1.4 Remote Access (Beta) private-LAN access

Scope: LAN HTTP traffic is unencrypted; TLS, passwords, public hosting, and automatic firewall changes are out of scope for this beta. Paired LAN devices receive full application authority (including agent dispatch and backend-owned file choosers), subject to the same confirmations and single-controller rules. Provider storage and approved execution records remain independent of this policy.

- `SEC-1.4.1` An explicit localhost-only switch MAY publish the Code60 application on the host's primary RFC1918 IPv4 address and existing gateway port.
- `SEC-1.4.2` The LAN switch MUST default to off and MUST store only the enabled preference in private gateway settings.
- `SEC-1.4.3` The gateway MUST NOT bind wildcard or public addresses, configure a router or firewall, or install another service when LAN access is enabled.
- `SEC-1.4.4` Operators SHOULD enable LAN access only on trusted private networks.
- `SEC-1.4.5` LAN access MUST always require a single-use 60-second pairing code, independently of local pairing policy.
- `SEC-1.4.6` LAN pairing codes MUST be bound to an exact LAN activation and origin, and MUST be invalidated on rotation, disable, address change, or backend restart.
- `SEC-1.4.7` The gateway MUST rate-limit LAN pairing submissions to at most ten per minute.
- `SEC-1.4.8` LAN pairing codes MUST use six cryptographically random digits displayed as `123-456` and MUST accept entry with or without the hyphen (local pairing retains its hexadecimal format).
- `SEC-1.4.9` LAN code rotation MUST exclude the immediately previous code, and code generation MUST reject active collisions within a finite retry limit.
- `SEC-1.4.10` Sessions MUST be ingress- and origin-bound, MUST use per-tab session storage, and MUST require explicit control takeover.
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

### 1.5 Container preview of agent-started web servers (Draft)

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

The desktop shell (`src/shell`) is an Electron window, tray and supervisor around the same backend. It adds no application logic and no second way to control the backend. Rationale: a desktop window is a more privileged container than a browser tab, so it is confined to the backend's own origin and given nothing the browser interface does not already have.

- `SEC-1.6.1` The shell window MUST load only the backend's own loopback origin; it MUST refuse every other navigation, redirect, and new window, and MAY hand only a credential-free `http` or `https` link to the system browser.
- `SEC-1.6.2` The shell window MUST run sandboxed with context isolation, without Node.js integration, without a preload script, and without embedded web views.
- `SEC-1.6.3` The shell MUST deny every web permission request except sanitized clipboard writes from the backend's own origin.
- `SEC-1.6.4` The shell MUST run the backend as a separate owned process on the Node.js runtime shipped in the package, MUST NOT run it on Electron's runtime, and MUST NOT pass Electron's own environment variables or `NODE_OPTIONS` to it.
- `SEC-1.6.5` The shell MUST reach the backend only through the private management protocol authenticated by its connection metadata (`SEC-1.2.6`), and MUST NOT hold project, run, provider, or credential data, except the attention summary of `SEC-1.6.11` (amended 2026-12-05).
- `SEC-1.6.11` The shell MAY read an attention summary of unread alerts to show operating-system notifications, a badge count and tray status. The backend MUST prepare that summary at the detail level the user chose for notifications, MUST include only alert titles and details (never prompts, transcripts, credentials or file contents), and the shell MUST keep it in memory only, never logging or persisting it.
- `SEC-1.6.6` A desktop package MUST disable the Electron fuses that run it as Node.js, honor `NODE_OPTIONS`, or accept debugger arguments, and MUST load its code only from an integrity-checked archive.
- `SEC-1.6.7` Starting at login MUST be off by default and MUST change only on the user's explicit choice in the shell; turning it off MUST remove only an entry Code60 itself wrote.
- `SEC-1.6.8` Changing the pairing policy from the shell MUST require an explicit confirmation (`SEC-1.2.8`), and a pairing code MUST be shown only in a native dialog and MUST NOT be logged or placed in a URL (`SEC-1.4.13`).
- `SEC-1.6.9` Closing the shell window MUST leave approved and scheduled work running, and Quit MUST stop the backend the shell started before the shell exits (`SEC-1.2.9`); a backend the shell did not start MUST be left running.
- `SEC-1.6.10` The desktop package build MUST verify the pinned SHA-256 of the Node.js runtime and the integrity of the backend payload before packaging either, and MUST NOT publish.

## 2. Agent permissions and execution policy

Scope: Code60 answers permission requests reported by an agent through ACP. This policy is not an operating-system sandbox and cannot constrain actions an agent does not submit for approval.

### 2.1 Approval modes by execution context

- `SEC-2.1.1` For manual application runs, the default policy allows `read`, `search`, `think`, and `edit` and prompts for other kinds; configuration and explicit application permission choices MAY alter these decisions.
- `SEC-2.1.2` Scheduled jobs MUST enforce their saved explicit allowlist and MUST deny all other permission requests.
- `SEC-2.1.3` The internal headless scheduler executor MUST NOT prompt for interactive approval.
- `SEC-2.1.4` For orchestration chats and their workers, auto-approval defaults to on; users MAY turn off **auto-approve** in the top **Workspace** header to review each new ACP request in the originating Relay, custom assistant, project chat, or worker and choose **Allow once** or **Deny**.
- `SEC-2.1.5` The **auto-approve** setting MUST persist across restarts and MUST apply to live sessions.
- `SEC-2.1.6` A permission request already awaiting review MUST still require an explicit user decision even after **auto-approve** is turned back on.

### 2.2 Once-only decisions, harness modes, and model defaults

- `SEC-2.2.1` When answering an ACP permission request, Code60 MUST select the matching once-only allow or deny option and MUST NOT grant an always-allow option.
- `SEC-2.2.2` If no matching once-only option exists for an ACP permission request, Code60 MUST answer the request as cancelled.
- `SEC-2.2.3` The provider's **Harness mode** MUST remain independent of Code60's approval policy; selecting an Ask mode MUST NOT be treated as disabling Code60 auto-approval, and any provider-side sandbox depends on that provider and its configuration.
- `SEC-2.2.4` Model and reasoning changes MUST accept only current connector-advertised values between turns.
- `SEC-2.2.5` Saving a role default MUST derive confirmed selections in the backend and MUST NOT trust renderer-supplied values.
- `SEC-2.2.6` Saved model and reasoning defaults MUST NOT alter approval policy or grant new worker authority.

### 2.3 Project Factory

Scope: a Factory belongs to one project. Every task has exactly one spec, and the task statuses from Queued to Needs attention are the Factory's own. A task enters Queued only when a person chooses Add To Factory Queue for a spec whose four steps they approved. On a schedule it builds the first queued task as a workflow in a worktree of its own, while the project is open. Rationale: the Factory builds queued tasks with nobody watching, so the queue holds only work that a person approved step by step, no agent is able to switch a Factory on or fill its queue, a build never waits on a person, and limits and Stop work without the cooperation of any model. A finished build leaves Code60 in two fixed steps the backend takes itself: a push of the build's own branch with the person's Git credentials (`SEC-4.5.11`) and one request that opens its pull request (`SEC-4.5.4`). No agent chooses what is sent or where, and each step is recorded, because nobody is watching when it happens. A reviewer that Code60 itself runs then reads the change, and its findings become a repair on the same pull request, within a limit a person saved. The reviewer has no tools and no project folder, so text in a change cannot make it act; what it writes is handled as data. An approved pull request is merged by the Factory only when a person turned that on, and only under `SEC-4.5.12` and `SEC-4.5.13`; otherwise it waits for a person. After a merge the Factory only reads the checks of the merge commit (`SEC-4.5.14`), because a wrong automatic revert or deployment would do more harm than a task that waits in Needs attention.

- `SEC-2.3.1` The Factory of each project MUST default to off and MUST stay off until a person turns it on in the Factory page; the Factory plugin, which only shows that page and the Add To Factory Queue buttons, MAY default to on. No agent tool MAY turn a Factory on or off or change what it is allowed to do (amended 2026-12-13: the plugin defaults to on so a person can find the Factory; every project's Factory still starts off).
- `SEC-2.3.2` A task MUST enter Queued only through a person's Add To Factory Queue in the page, and only when that person has approved all four steps of the task's spec. The Factory MUST record the spec revision that was approved, and MUST move the task out of Queued when that spec changes, until a person approves it and queues it again. No agent tool MAY queue a task or approve a spec step, and no page request other than the Factory's queue method MAY move or create a task in Queued, Building, In review or Deploying.
- `SEC-2.3.3` A Factory build MUST NOT wait for an answer from a person. It MUST allow a permission request only under the settings a person saved in the Factory page and the rules that already apply to workflows, and MUST deny every other request. The Factory MUST stop a build that asks a person a question and MUST move its task to Needs attention.
- `SEC-2.3.4` The backend MUST enforce the limits a person saved for a Factory on the minutes one build or repair may take and the minutes it waits for checks before a merge and after one, on the number of builds of one approved spec and on the number of reviews of one build, outside the control of any model, and MUST move the task to Needs attention when one is reached.
- `SEC-2.3.5` The Factory MUST take the branch, the base branch, the commit and the repository of every push and pull request from its own saved state and from the open project's repository, and MUST NOT accept any of them from an agent or from the browser.
- `SEC-2.3.6` Only the answer of the reviewer session that Code60 ran for a commit MAY count as a review of it, and only for that exact commit; text from GitHub, from any other agent and from an earlier commit MUST NOT count. The reviewer MUST run as one isolated turn with every permission denied, without tools, connectors or the project folder, and MUST be given the diff and the spec as data. An answer Code60 cannot read, a diff it could not give whole and a branch that is not at the pushed commit MUST move the task to Needs attention and MUST NOT count as approval. The Factory MUST pass a reviewer's findings on only as bounded text.
- `SEC-2.3.7` Turning a project's Factory off, switching the Factory plugin off, closing the project, or moving a task out of Building, In review or Deploying MUST prevent the Factory from starting a build or a repair for that project or task and from moving that task forward afterwards, and MUST prevent every later push, pull request, comment and merge for it, and a verdict that arrives afterwards MUST be dropped; a change that was already sent MUST stay on record. The Factory MUST send at most one change outside Code60 per step, so that a person can stop it between a push and a pull request or between an approval and a merge. Turning the Factory off or moving a task out of Building or In review MUST also stop the build or repair in progress. The Factory MUST build only on a branch it names itself from the task's identity under the fixed prefix `code60/factory-`, starting from the base branch a person saved.
- `SEC-2.3.8` The Factory MUST record every push, pull request, comment and merge it sends on the task, with the commit when it is known and the outcome as done, failed or unknown, and MUST keep that record when the task is queued again. It MUST save that it is about to ask for a pull request, post a comment or ask for a merge before it does, MUST NOT send any of them again when no answer was saved, and MUST record that outcome as unknown; an unknown pull request or merge MUST move the task to Needs attention.

## 3. Local data, transcripts, and diagnostic logs

### 3.1 Run records and transcripts

Code60 stores run records and transcripts as unencrypted local `run.json` and `events.jsonl` files, plus project metadata and saved configurations in the connected SQLite database (for non-Git runs, the directory key is derived from the directory's absolute path). Filesystem permissions do not protect against processes running as the same user, administrator access, backups, or copies. Records can contain initial and follow-up prompts, agent messages, thoughts, raw ACP updates, tool inputs/outputs, stderr, and process metadata.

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
- `SEC-3.1.5` CLI progress output MUST omit tool/permission titles and status reasons, and ACP provider failures MUST use generic messages rather than echoing raw provider error text (preserving result fields and exit-code semantics).
- `SEC-3.1.6` Users SHOULD NOT attach whole run directories or raw logs to public issues.
- `SEC-3.1.7` Users SHOULD inspect and redact any shared material (including prompts, tokens, private paths, source code, and personal information) before sharing it.
- `SEC-3.1.8` Users SHOULD NOT place credentials in prompts or configured command arguments; agents authenticate through their own CLIs.

### 3.2 Application diagnostic logs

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

Contributor dev telemetry is a development aid for people working on Code60 itself ([Contributor Dev Telemetry](knowledge/operations/runbooks/dev-telemetry.md), `KB-OPS-018`). It writes a full-fidelity JSONL record of what Code60 did to `$XDG_STATE_HOME/code60/dev-telemetry`, for the contributor's own coding agent to read with `code60 telemetry`. `SEC-3.2` governs the diagnostic log only and is unchanged by this section.

- `SEC-3.3.1` Dev telemetry MUST be off unless the process environment sets `CODE60_DEV_TELEMETRY=1` (or `true`); no setting, page or operation MAY turn it on. While off, Code60 MUST NOT create its directory, start its timers, install its process listeners or accept browser telemetry.
- `SEC-3.3.2` A backend that starts with dev telemetry on MUST print the telemetry directory to stderr, and the gateway MUST tell only loopback pages that it is on.
- `SEC-3.3.3` Dev telemetry MAY record prompts, transcripts, raw ACP and tool payloads, operation values and results, command arguments, absolute paths, and error messages with stacks, unlike `SEC-3.2.4` and `SEC-3.2.5`. It MUST NOT record environment values, and every string it writes MUST first pass the credential redaction of `SEC-3.2.6` (`diagnosticText`).
- `SEC-3.3.4` Dev telemetry storage MUST be a private directory (`SEC-3.2.7`), bounded in record size, segment size, total size and age, with dropped records counted in the files; writing it MUST NOT change the outcome of the work it observes.
- `SEC-3.3.5` Dev telemetry MUST stay on the local machine. The gateway MUST NOT offer a read path to it and MUST NOT expose it to agents or MCP (`SEC-3.2.11`); the only gateway path is a write-only, schema-bounded ingest for `renderer.*` records from a loopback page while telemetry is on. Contributors and their agents read the files directly.
- `SEC-3.3.6` Crash hooks installed for dev telemetry MUST keep Node's default behavior: an unhandled rejection or uncaught exception still ends the process as it would without them.

## 4. External providers, MCP connectors, and updates

### 4.1 Provider data transmission and continuation

Local record storage does not mean task data remains on the local machine: Code60 sends prompts and context to the configured agent process, which can transmit prompts, repository content, and tool output to external services. Search overviews and memory extraction also send selected evidence (including project-file excerpts for search overviews) to the configured agent; temporary working directories and denied helper permission requests are not filesystem sandboxes.

- `SEC-4.1.1` Users SHOULD review each configured provider's privacy, retention, and training policies separately.
- `SEC-4.1.2` Session continuation MAY restore a provider session or send a handoff summary built from saved prompts, messages, and tool-call summaries.

### 4.2 Scoped provider and Codex setup

Custom launch overrides retain external setup. Providers own their persistent credentials, and dev-container homes retain managed binaries and credentials. The one exception is the built-in Code60 Agent (`src/commuter`), which has no login of its own: Code60 stores its OpenRouter API key (`SEC-4.2.17` to `SEC-4.2.21`).

- `SEC-4.2.1` An explicit human setup action MAY install only the catalog harness release artifacts fixed in application policy into versioned private Code60 storage.
- `SEC-4.2.2` Before atomic activation of a catalog harness, Code60 MUST verify integrity, archive containment, ownership, and executable layout.
- `SEC-4.2.3` Catalog harness setup MUST refuse root execution, external overwrites, lifecycle scripts, and shell-profile or service edits.
- `SEC-4.2.4` Provider authentication MUST belong to the controlling page's single setup attempt (including over LAN) and MUST allow only fixed provider login operations and validated HTTPS destinations.
- `SEC-4.2.5` Device codes, OAuth URLs, and pasted authorization codes MUST be treated as ephemeral owner-bound values and MUST NOT enter shared state, request-receipt caches, diagnostics, transcripts, or browser storage.
- `SEC-4.2.6` Provider setup MUST NOT expose a generic terminal, shell, provider-server proxy, package selector, or credential reader.
- `SEC-4.2.7` Operators MUST treat persistent dev-container homes containing managed binaries and provider credentials as private user state, not a disposable cache.
- `SEC-4.2.8` Cancelling provider setup MUST NOT log out the provider or remove already-issued credentials.
- `SEC-4.2.9` Provider setup cleanup failures MUST block further setup attempts until owned processes stop.
- `SEC-4.2.10` As a narrow exception to package installation restrictions, the authenticated controlling browser MAY explicitly request installation of the fixed `@openai/codex@0.171.0` package from `https://registry.npmjs.org`.
- `SEC-4.2.11` Browser setup operations MUST NOT accept a command, path, package name, or environment override.
- `SEC-4.2.12` Managed Codex installation MUST run as the non-root backend user with npm lifecycle scripts disabled, isolated npm configuration, private staging, and atomic activation under `~/.local/share/code60/providers/codex/0.171.0`, preserving existing CLIs and user configuration.
- `SEC-4.2.13` The owned Codex app-server process MUST perform only initialization and structured ChatGPT device-code login over bounded stdio and MUST accept only `https://auth.openai.com/codex/device`.
- `SEC-4.2.14` The backend MUST run at most one setup attempt at a time and MUST enforce deadlines of ten minutes for installation, fifteen minutes for login, and fifteen seconds for protocol requests.
- `SEC-4.2.15` Cancel, dismissal, reload, control loss, configuration replacement, and shutdown MUST abort owned setup work and await cleanup of its owned process tree (a POSIX process group; on Windows a kill-on-close Job Object).
- `SEC-4.2.16` Normal agent work and fresh post-login verification MUST use ACP without login-process tools.
- `SEC-4.2.17` The built-in Code60 Agent MUST ship inside the Code60 package and run with Code60's own Node.js; setup MUST NOT download or install anything for it.
- `SEC-4.2.18` Code60 MAY store exactly one provider credential, the Code60 Agent's OpenRouter API key, and MUST store it only through the bounded private-pipe operating-system credential store helper (Keychain, Secret Service, or Windows Credential Manager) at the fixed service `code60.provider.openrouter` or, after explicit per-entry consent when no keychain is usable, in backend RAM until restart; never in configuration, preferences, or files. An operator MAY instead supply the key in the backend's process environment as `OPENROUTER_API_KEY`, the supported path for container deployments: the backend MUST take it once at startup, MUST remove it from its own environment before starting any other process, MUST hold it only in backend RAM, and MUST NOT copy it into the keychain, configuration, preferences, diagnostics, or files. In the container image, launchers and the health check MUST name their executables by absolute path, and every entry point other than the backend's serve command MUST drop the variable before running.
- `SEC-4.2.19` The OpenRouter key MUST be write-only from the browser: setup and the Providers page MAY set, replace, or remove it and read a fixed status, and no gateway response, snapshot, diagnostic, transcript, or browser storage MAY carry the key. Entry follows `SEC-4.2.4` and `SEC-4.2.5`. An environment-supplied key MUST be read-only from the browser: set, replace, and remove MUST be refused while it is present, and setup MUST NOT ask for a key.
- `SEC-4.2.20` The backend MUST inject the stored or environment-supplied key as `OPENROUTER_API_KEY` only into processes launched with the catalog `code60` command, and MUST NOT inject it into, or let it be inherited by, other providers, custom commands, terminals, helpers outside that provider, or MCP connectors. An environment-supplied key takes precedence over a stored one. The Code60 Agent MUST take the key out of its own environment before any tool, extension, or MCP server starts, holding it only in memory for model calls.
- `SEC-4.2.21` Agent stderr diagnostics MUST redact OpenRouter keys (`sk-or-…`) before clipping, per `SEC-3.1.3`.
- `SEC-4.2.22` Disconnecting the only connected provider MUST remove membership only, MUST NOT remove, rotate, or log out any credential (consistent with `SEC-4.2.8`), and MUST require stopped agent work and no setup transaction. Reconnecting MUST use the normal verified setup transaction, and the browser MUST still be unable to read a stored key (`SEC-4.2.19`).

### 4.3 MCP connectors, credentials, and guarded file writes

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

The desktop app updates itself from the project's GitHub Releases. Rationale: an update replaces the program that holds the user's credentials and starts their agents, so it is the most valuable thing an attacker could substitute. It is therefore accepted from one source fixed when the package is built, only when the user asks, and only after it is verified against an identity that the running package already carries. A build with no such identity does not update itself at all.

- `SEC-4.4.1` The browser MUST NOT download or install application updates, and the backend, its gateway routes, the management command and agent tools MUST NOT check for, download, verify, or apply one.
- `SEC-4.4.2` Only the desktop shell MAY check for, download, verify, and apply an application update, and only its entry point MAY import the update library. The update source MUST be the one written into the package's integrity-checked application archive when it was built: the GitHub Releases of `CodeManufactoryLLC/Code60` in every released package. It MUST NOT be taken from the environment, a setting, the command line, the backend, or the browser, and a source that is not HTTPS MUST be refused, except a loopback address in a package built for the update test. An operator updates the Docker image by pulling a newer tag and recreating the container (see [Docker distribution](knowledge/operations/distribution/docker.md)) (amended 2026-12-02: replaces the rule that Code60 never updates itself, for the desktop app).
- `SEC-4.4.3` Provider network access MUST remain independent of the application update process.
- `SEC-4.4.4` The shell MUST NOT check for, download, or install an update on its own: not at startup, not on a schedule, and not when Code60 quits. A check MUST start only from the user's **Check for updates…** menu entry or from the `--update` command-line switch. From the menu, the download and the install MUST each be confirmed by the user. The `--update` switch is the user's consent to the whole update. Installing MUST stop the backend the way Quit does.
- `SEC-4.4.5` A downloaded package MUST be verified before it is run, against an identity the running package already carries. On Windows its Authenticode signature MUST be valid, trusted by the system, and name the same publisher as the running program's own valid signature; the publisher is read from the running program, so it cannot be changed by editing a file. On macOS its code signature MUST satisfy the running app's own signing requirement. A Linux AppImage MUST match a SHA-512 listed in release metadata whose Ed25519 signature verifies against that key, and the shell MUST check that metadata before it downloads the package. A package or metadata that fails MUST NOT be run or installed, and the running version MUST stay in place.
- `SEC-4.4.6` A package with no identity to verify against (an unsigned Windows build, an ad-hoc signed macOS build, a Linux build without a metadata key), a `deb` install, and a source checkout MUST NOT update themselves and MUST make no update request. They tell the user why.
- `SEC-4.4.7` The shell MUST accept only a release whose version is strictly later than the running one by semantic-version precedence. It MUST refuse the same version, an earlier version, and a version it cannot parse. A release build MUST refuse every prerelease; a prerelease build MAY move to a later prerelease or to a release.
- `SEC-4.4.8` Update failures MUST be shown as fixed messages. Text, addresses, and errors received from the update source MUST NOT be shown to the user, logged, or passed to the backend.

### 4.5 GitHub integration

The GitHub integration is a backend-owned connection to `github.com` for the `origin` repository of one open project at a time, and, for reads only, of the known projects a read across projects names (`SEC-4.5.15`). It reads, and it makes a short fixed list of changes only when the user asks for one in the GitHub page or allows one a project chat's agent asks for (`SEC-4.5.4`, `SEC-4.5.7`). The exceptions belong to a project's Factory: the pull request it opens for a finished build after pushing the build's branch with the person's own Git credentials (`SEC-4.5.11`), its reviewer's comment on that pull request, and, where a person turned merging on, the merge of that pull request (`SEC-4.5.12`). Its token is an integration credential, separate from the single provider credential of `SEC-4.2.18`, and is the only other secret Code60 stores outside the MCP credential vault. Rationale: reading pull requests, issues, and checks, and commenting, merging, closing or rerunning failed checks, need an authenticated GitHub API call, and a backend-held token keeps that credential away from agent processes. A container has no keychain, so a token entered in the browser is lost on every restart; `SEC-4.5.1` therefore lets an operator supply the token in the backend environment, under the same take-once, memory-only rules as the environment-supplied provider key of `SEC-4.2.18`. With several projects open, the GitHub page names the project to read by an opaque identifier (`SEC-4.5.8`), so the browser never supplies a path or a repository name. A project's stored identifier is as opaque as the instance identifier of its runtime: it is a random value the database stores when the project is first added and deletes when the project is forgotten, so it carries no path and never names a forgotten project, and it lets a page keep naming the same project across reopening and restarts. A project's own page shows its pull requests and issues whether or not the project is open, so a read across projects takes each folder from the database rather than from a loaded runtime: loading every known project only to read GitHub would start their runtimes, and the folder and its `origin` URL are the person's own, read with the same fixed local Git command as for an open project. Such a read changes nothing, so the open-project rules for changes stay as they are.

- `SEC-4.5.1` Code60 MAY store exactly one GitHub credential, either a personal access token or a GitHub App sign-in (`SEC-4.5.10`), and MUST store it only through the bounded private-pipe operating-system credential store helper (Keychain, Secret Service, or Windows Credential Manager) at the fixed service `code60.integration.github` or, after explicit per-entry consent when no keychain is usable, in backend RAM until restart; never in configuration, preferences, or files. An operator MAY instead supply the token in the backend's process environment as `CODE60_GITHUB_TOKEN`, the supported path for container deployments: the backend MUST take it once at startup, MUST remove it from its own environment before starting any other process, MUST hold it only in backend RAM, and MUST NOT copy it into the keychain, configuration, preferences, diagnostics, or files. An environment-supplied token takes precedence over a stored one, a blank variable counts as unset, and a malformed value MUST NOT be sent to GitHub. In the container image, every entry point other than the backend's serve command, and the health check, MUST drop the variable before running. The development launchers MAY pass the variable through only when the operator set it, MUST pass it to the development backend only, and MUST NOT put its value on a command line or in a generated configuration file.
- `SEC-4.5.2` The GitHub token MUST be write-only from the browser: the GitHub page MAY set, replace, or remove it, start or cancel a sign-in, and read a fixed status with the account login and name, the token's kind, the expiry GitHub reports for it or when the sign-in ends, and the code of a sign-in that is waiting, and no gateway response, snapshot, diagnostic, transcript, agent tool result, or browser storage MAY carry the token. An environment-supplied token MUST be read-only from the browser: set, replace, and remove MUST be refused while it is present, before any request to GitHub or the keychain.
- `SEC-4.5.3` The backend MUST send the GitHub token only in the `Authorization` header of HTTPS requests to the fixed origin `https://api.github.com`, and a sign-in's refresh token only in the body of a renewal to the fixed `https://github.com/login/oauth/access_token`, through the guarded network boundary of `SEC-4.3.6`, MUST NOT follow redirects with either, and MUST NOT inject it into, or let it be inherited by, any agent, provider, terminal, helper, Git command, or MCP connector.
- `SEC-4.5.4` The GitHub integration MUST read only with REST `GET` requests and `POST` requests to `/graphql` that carry a query from a fixed list defined in the backend, and MUST NOT send a GraphQL mutation other than the one fixed mutation that adds a pull request to its merge queue at a named head commit, which only the Factory's merge of `SEC-4.5.12` MAY send. It MAY make only these changes, each as a fixed REST request on the project's own repository, or as that mutation where the base branch merges through a queue: comment on a pull request or issue, merge a pull request only while its head is the commit the user saw, close or reopen a pull request or issue, rerun the failed GitHub Actions runs of a pull request's head commit, and open a pull request from a branch under the fixed prefix `code60/factory-` into the base branch a person saved for that project's Factory. It MUST make a change only when the user asks for it in the GitHub page or allows an agent's request for it under `SEC-4.5.7`, except that only the Factory of that project (`SEC-2.3.*`) MAY open a pull request, and neither a page request nor an agent tool MAY, and that the Factory MAY comment on the pull request it opened with its reviewer's findings and MAY merge it under `SEC-4.5.12`; MUST ask the user to confirm a merge or a close in the page first unless the Factory merges under `SEC-4.5.12`, MUST send each change at most once and never retry it, and MUST report a change that got no answer as unknown rather than as failed. It MUST NOT send any other request that changes GitHub, and MUST NOT push, fetch, or run any other Git network operation (the Factory's push of `SEC-4.5.11` is a Git command of the backend that never carries this integration's token); it MAY read the `origin` remote URL of each open project locally, and of each known project a read of `SEC-4.5.15` names.
- `SEC-4.5.5` Before storing a token or a sign-in the backend MUST verify it with GitHub, and a rejected one MUST NOT replace a stored one. An environment-supplied token is never stored; the backend MUST report one that GitHub rejects as a fixed problem and MUST NOT fall back to a stored token.
- `SEC-4.5.6` The backend MUST derive each repository only from the `origin` URL of a currently open project, or of a known project's stored folder for a read of `SEC-4.5.15`, and only when that URL names `github.com`, MUST validate the owner and name against fixed patterns, MUST drop any credentials embedded in that URL, and the browser MUST build GitHub links from the validated owner, name, and number rather than from URLs in GitHub responses.
- `SEC-4.5.7` GitHub agent tools MUST be offered only to project chat orchestrators (never to Relay, Custom Assistants or workers, per `SEC-1.3.4`), MUST validate their arguments, MUST return bounded results that mark GitHub-authored text as untrusted data, and MUST report failures as fixed messages without GitHub response text. A tool that changes GitHub MUST name one change from the fixed list of `SEC-4.5.4`. Before sending it, Code60 itself MUST ask the user in that chat's pending approvals with a title that names the change, the item and the repository, and MUST send nothing unless the user allows it. Neither a provider's permission rule nor the general auto-approval MAY answer that ask; only a separate GitHub auto-approval setting, which MUST default off, MAY skip it. The ask MUST be denied when nobody can answer it (headless), when the chat has no active request, or when the tool call is withdrawn first, and its decision MUST be recorded on the run. Turning auto-approval off at the project trust prompt MUST also turn the GitHub setting off.
- `SEC-4.5.8` The GitHub page MAY list the validated owner and name of each open project's `origin` repository, read locally without any request to GitHub, and MAY read or change (`SEC-4.5.4`) one of those repositories per request. The browser MUST name the project only by an opaque identifier, either its open-project instance identifier or its stored known-project identifier, together with the database epoch, and MUST NOT supply a path, URL, owner, or repository name. Except for a read of `SEC-4.5.15`, the backend MUST refuse an identifier that does not name a currently open project of the current database, and MUST discard a read's result when that project closes or the database is replaced during the read; the outcome of a change MUST still be reported, because it may already have happened on GitHub. Agent tools MUST remain bound to their own chat's project.
- `SEC-4.5.9` The backend MAY keep GitHub answers, their ETags and a rate-limit pause in backend memory so that pages, tabs and agent tools share reads. It MUST key them by a hash of the token, MUST drop them when the token is replaced, removed or rejected, MUST NOT persist them, and MUST NOT give one token's answers to a request made with another. A rate-limit pause MUST end at GitHub's reported reset time or after at most one hour.
- `SEC-4.5.10` GitHub sign-in MUST use the device flow of the Code60 GitHub App, identified only by its public Client ID; Code60 MUST NOT hold a client secret or private key for it. The backend MUST send only form requests to the fixed `https://github.com/login/device/code` and `https://github.com/login/oauth/access_token`, MUST keep the device code in backend memory, MUST show the user code only after checking its fixed pattern, and MUST link to the fixed `https://github.com/login/device` rather than a URL from the response. It MUST poll no faster than GitHub's interval and MUST stop when the code expires, the user refuses, or any connection change cancels it. It MUST renew the token at most once at a time, MUST store the rotated pair before using it (when the keychain that held the sign-in refuses the rotated pair, the backend MAY keep it in RAM until restart and MUST then report the credential as kept in memory), MUST NOT retry a renewal that got no answer, and MUST report a refused or expired renewal as a rejected token, so the user signs in again.
- `SEC-4.5.11` The backend MAY run `git push` only for the Factory of an open project, only to the `origin` remote, and only to send the commit at the tip of a local branch under the fixed prefix `code60/factory-` to a branch under the same prefix (the task's own branch), after that Factory's build or repair completed. It MUST pass fixed arguments with a full commit hash, MUST NOT force push, delete a remote branch, push a tag or push to any other branch name, MUST run with a timeout and without prompting, MUST use the Git credentials of the person and MUST NOT give the GitHub token to Git (`SEC-4.5.3`), and MUST NOT pass Git's output for a failed push on to the browser or an agent.
- `SEC-4.5.12` The Factory MAY merge without a confirmation in the page only when a person turned merging on for that project's Factory, a setting that MUST default off and that no agent MAY change (`SEC-2.3.1`). It MAY merge only a pull request that it opened from a branch under the fixed prefix `code60/factory-`, only while GitHub reports that pull request open with its head at exactly the commit the Code60 reviewer approved (`SEC-2.3.6`), and only when every check run and commit status GitHub reports for that commit has ended and none of them failed; a commit with no check MUST NOT be merged unless a person saved that no check is needed. The backend MUST read that state from GitHub immediately before it asks, MUST name the approved commit in the request so that GitHub refuses a head that moved, MUST ask at most once per pull request, either for the merge or for the merge queue where the base branch has one, MUST NOT bypass or change branch protection, and MUST move the task to Needs attention when GitHub refuses, when the outcome is unknown, or when a queued pull request leaves the queue without a merge.
- `SEC-4.5.13` The Factory MUST NOT merge a pull request that changes a protected path, and MUST leave it for a person to merge. The backend MUST compute the changed paths itself with Git, between the commit the build started from and the approved commit, counting both the old and the new path of a renamed file, and MUST NOT merge when it cannot compute them. The protected paths MUST always include everything under `.github/` and every file named `CODEOWNERS`, `SECURITY.md` or `CONSTITUTION.md`, compared without regard to case; a person MAY add patterns in the Factory's settings, and no setting MAY remove the fixed ones.
- `SEC-4.5.14` After a pull request of the Factory is merged, by the Factory or by a person, the Factory MUST only read the checks of the merge commit, and MUST move the task to Done when they have all ended and none failed and to Needs attention when one fails or they do not complete within the saved limit. It MUST NOT revert, deploy, push, comment or send any other change for that task after the merge.
- `SEC-4.5.15` A read across projects MAY name up to 32 known projects of the current database, each only by its stored known-project identifier, together with the database epoch, whether or not the project is open, and MUST only read (`SEC-4.5.4`). The backend MUST take each folder from the database and never from the request, MUST derive each repository from that folder's local `origin` URL under `SEC-4.5.6`, MUST answer an identifier the database does not know without reading anything for it, MUST report a project whose remote or read fails as that project's own fixed state and problem without failing the others, MUST refuse the whole read when its database epoch is not current, MUST discard the whole result when the database is replaced during the read and a project's result when that project is forgotten during it, and MUST return for each project only its fixed state and problem, the validated owner and name, and bounded lists of open pull requests, recently merged pull requests and open issues, never a path, URL or token.

### 4.6 Code Mode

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

- `SEC-5.1.1` Only the latest released version of Code60 is REQUIRED to receive security fixes.
- `SEC-5.1.2` Reporters SHOULD upgrade to the latest release before reporting an issue when practical.

### 5.2 Reporting a vulnerability

- `SEC-5.2.1` Reporters MUST submit suspected vulnerabilities privately to **[support@code60.dev](mailto:support@code60.dev)**.
- `SEC-5.2.2` Reporters MUST NOT open a public issue or publish exploit details before coordinated disclosure.
- `SEC-5.2.3` Vulnerability reports SHOULD include the affected version, platform, steps to reproduce, potential impact, and a minimal example when possible.
- `SEC-5.2.4` Vulnerability reports MUST NOT include credentials, private prompts, or other sensitive data.
- `SEC-5.2.5` Maintainers SHOULD acknowledge vulnerability reports within five business days, then share an assessment and coordinate fixes and disclosure with the reporter (this target is not a guarantee of a fix date).

### 5.3 Automated security reviews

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
