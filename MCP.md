# MCP configuration

Use **Integrations → MCP Servers** to manage User or open-project definitions. The dedicated
files are `$XDG_CONFIG_HOME/code60/mcp.json` (default `~/.config/code60/mcp.json`)
and `<canonical-project>/.code60/mcp.json`. Missing files mean empty defaults.
`config.json.mcpServers` is no longer supported; no migration or fallback is provided.

```json
{
  "version": 1,
  "servers": {
    "docs": {
      "label": "Documentation",
      "enabled": false,
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/server.js"],
      "env": {}
    }
  }
}
```

Project IDs always shadow User IDs, even while disabled or unapproved. Project
approval binds the canonical/native project identity and exact saved revision.
Review commands, arguments and bindings before approval or a stdio connection test.
A test launches code and discovers tools, but never calls a business tool.

Enable/Disable and approval changes apply to future connections. Existing sessions
retain their captured configuration. **Disconnect** revokes selected connections
immediately without changing enablement. **Reconnect** previews all connectors
in the owning ACP session, requires an idle turn and provider load/resume support,
and obtains fresh capabilities without replaying work. Otherwise start a new session.
Unavailable servers warn while the agent and other available tools remain usable.

Configuration validity, enabled state, approval, authentication and connection
health are separate. Untested means **Not tested**. Unresolved credential references
and OAuth mean **Authentication required**. Use **Authentication** on a local
definition for credential entry or reviewed OAuth sign-in. Configuration recovery,
owned cleanup verification and safe troubleshooting reports are available below.
Dedicated integrations, Code60-owned OAuth
registrations/client IDs/secrets, hosted authentication and legacy SSE are excluded.
See the [FAQ](knowledge/reference/faq/orchestration-and-workers.md#does-code60-support-mcp),
[architecture](ARCHITECTURE.md) and
[MCP storage recovery](knowledge/operations/runbooks/mcp-storage.md) and [MCP runtime recovery](knowledge/operations/runbooks/mcp-runtime-auth.md).

## Browser modes in chat

Relay, Custom Assistants and project chats include the `code60_browser` tool.
You do not need an MCP configuration entry or a Settings selector. Tell the
assistant what you prefer:

- “Open this page headlessly and take a screenshot.”
- “Use a visible browser so I can watch.”
- “Use my existing browser where I’m already signed in.”

Headless is the default. Headless and Visible use separate in-memory profiles;
Existing Browser connects to Chrome through Microsoft's
[Playwright extension](https://github.com/microsoft/playwright/tree/main/packages/extension#readme).
Install the extension and approve its connection/tab selection when prompted.
Code60 does not bypass that approval or configure an extension token. This
controls web content, not native desktop applications.

Install Chrome and Node.js/npm on the machine running Code60. Playwright starts
only when needed through `npx -y @playwright/mcp@0.0.84`, which may download the
package on first use. Mode selection alone never downloads or launches it.
Each live chat owns its connection and preference. Switching modes closes its
previous connection and loses isolated state; there is no automatic fallback.
Cancel releases the browser connection; Stop, Undo, replacing the conversation
and quitting clean up its processes. External website changes are not reversed
by message Undo. App restart starts with Headless, preserving chat history.
The managed browser tool is not given to workers, setup probes, helpers or the
scheduler; your explicitly configured servers remain independent.

For agent integrations, use the provider's actual catalog path for
`code60_browser`. Call `{"action":"set-mode","mode":"visible"}` (or
`headless`/`existing-browser`), then `{"action":"list-tools"}`. Invoke a
discovered tool with, for example,
`{"action":"call","name":"browser_navigate","arguments":{"url":"https://example.com"}}`.
`status` reports the selected mode and connection; `close` releases it. Calls
must be sequential. A request is bounded to 100 seconds; errors require inspection
before retrying. Existing Browser prerequisites and real browser availability are
checked on use, never inferred from successful provider setup.

Managed Playwright launches in an application-controlled npm context outside
repositories, with fixed npm configuration and package pinning. Only product-allowed
browser tools are exposed; host-code execution, installation, file upload and
page-registered WebMCP tools are unavailable. Automatic captures have a 32 MiB
budget and are temporary. Use an explicit filename directly in the conversation
workspace to retain a requested file across mode changes. Browser authority ends
on cancellation, turn failure/timeout or process exit. Cleanup waits for isolated
Chromium to acknowledge closing; unverified cleanup is reported for retry.

## Bundled starter file

[`mcp.default.json`](mcp.default.json) is a disabled version-one document containing
optional pinned Playwright and Context7 templates. Guided Add offers the same
reviewable definitions. Nothing is loaded or launched automatically. Explicitly
adding and enabling a template allows a new approved session to run its configured
command, including any downloads requested by npx. Install prerequisites yourself.
These templates are distinct from dedicated integrations and the built-in browser.

## Fields and provider support

Require version 1, a servers object, label, enabled and the transport's fields.
Server IDs use lowercase alphanumerics/hyphens, begin with an alphanumeric, and
have at most 64 characters; code60 is reserved. Stdio uses command, args and env;
Streamable HTTP uses url, headers and auth. Bindings explicitly use `{ "value":
"non-secret literal" }` or `{ "credentialRef": "reference" }`; header references may
have a non-secret prefix. OAuth metadata contains scopes and optional clientId and
clientSecretRef, never tokens or discovered endpoints. Transport-owned HTTP headers
cannot be overridden. Stdio processes use an allowlisted base environment, not the
backend's private credential environment. Relative paths resolve from the actual
owning session/worktree; configuration still comes from the canonical project.

Files are strict JSON with bounded safe validation. Prototype record keys are rejected
rather than silently dropped. Comments, duplicate decoded
keys, unknown/transport-mismatched fields, SSE and URL user information are rejected.
Both transports are exposed to ACP through fixed local stdio adapters, so optional
ACP HTTP support is unnecessary. Tools only: no resources, prompts, sampling or
elicitation. Existing ACP permission handling remains in place; annotations never
grant authority. Calls require the owning active turn and are never automatically
replayed after transport/authentication failure.

### Using a separately configured Playwright server in Chat

After enabling Playwright, start a **new chat** and ask:

> Use the configured playwright server, rather than the managed browser tool, to
> open https://example.com, take an accessibility snapshot,
> report the page title and main heading, and save a screenshot as example-com.png.
> Report the screenshot's full path. Do not substitute shell commands or webfetch
> on your own. If you find a viable non-MCP path to the same result, describe it
> and ask for my permission first.

Providers choose how models call MCP tools. OpenCode 2.2.6 exposes them inside
its Code Mode `execute` tool, not as direct top-level `playwright_browser_*`
calls. The default operating contract explains this wrapper. For example,
when listed in the provider's catalog, navigation is an `execute` call with
`{"code":"return await tools.playwright.browser_navigate({url:'https://example.com'})"}`.
Use the actual catalog names if you renamed the server. A model claiming
unavailability without trying discovery or the wrapper is not proof of a server
failure. Custom operating-contract overrides may need the same guidance.

## Which sessions receive servers?

Project chats/workers resolve their bound canonical project, independent of sidebar
selection and copied worktree configuration. Relay/custom assistants use User;
their project-targeted workers resolve the target project. Every ACP session has
separate upstream instances and fresh capabilities, including load/resume, handoff
and continuity replacement. Scheduler, provider verification, memory/search and
other isolated helpers receive no managed connectors. Invalid/unsafe/recovery-blocked
configuration blocks managed connections in that context and never falls back to a
shadowed definition.

## Code Mode

Code Mode lets an agent call tools by writing one short script, so only the script's
final value returns to the model. It is being built in phases.

It is on for a provider once that provider has passed the Code Mode smoke run
(`npm run test:code-mode:live -- --provider <id>`). The **Code Mode** column of the
provider table in [COMPATIBILITY.md](COMPATIBILITY.md) says where each provider
stands: **On**, **Not yet verified** (it keeps direct servers) or **Its own**. A
provider that is not in the catalog keeps direct servers. To turn it off for one
provider, use the **Code Mode** switch beside that provider in Integrations →
Providers; the switch appears only for a provider that is **On**. A change applies to
sessions that start after it: a session keeps what it was given when it started.

To see whether Code Mode helps or hurts one provider, run
`npm run measure:code-mode:live -- --provider <id>`. It gives the provider each task
twice, once with the script server and once with the connectors themselves, and both
times with 40 filler tools so the tool list has a realistic size (`--extra-tools <n>`
changes that). The tasks come in two sets (`--set <name>` runs one):

- `smoke`: the smoke run's four requests, each one or two connector calls.
- `scenarios`: a single lookup, a chain of five calls that depend on each other, a
  search that returns 200 rows for a two-part answer, twenty independent calls whose
  results are added up, and one session of six turns.

It prints, for each way and each task, how many sessions finished and, per session,
the cost the provider reported, the tool calls made and the tokens, with prompt-cache
reads and writes apart. A session of several turns also shows its cost turn by turn.
When the sessions pin down a price for each kind of token, the cost is also split by
kind.

It calls Code Mode worse when it finishes more than 10 points fewer tasks, or costs
more than 10% more while finishing no more. Cost is compared task by task and the
verdict needs the difference to be clear of chance: its interval (about 95%) is
printed, and a difference more trials could reverse is reported without a "worse"
verdict. A raw token total is not judged: most of a turn's tokens are the cached
prompt read again on each model request, which is charged at a fraction of fresh
input. A provider that reports no cost is judged on task success alone. Each way needs
12 completed trials for a verdict. `--dry-run` lists the sessions without calling a
provider; a real run is billed. `--record` writes the counts and averages, never
prompt or reply text, to `evals/measurements/`.

Where it is on, a chat or worker receives one `code60-script` server in place
of its managed connectors, and a worker also in place of `code60-code`. It has two
tools: `code60_search_tools` returns the TypeScript signatures of the tools a script
may call, and `code60_execute` runs JavaScript that calls them as
`await tools.<server>__<tool>(args)`. A script reaches exactly the connectors the
session would otherwise have received (see "Which sessions receive servers?") and,
for a worker, the read-only codebase search tools. Tools that change Code60 state,
such as worker dispatch, stay direct calls.

Scheduled Jobs never receive Code Mode. Neither does an OpenCode
session, because OpenCode already puts every server behind its own Code Mode; it
keeps direct servers.

A script runs in a new sandbox with no filesystem, network, timers or imports,
only inside the session's active turn, and within fixed limits on time, memory,
tool calls and returned size. The answer lists every tool call the script made, in
order, including after a failure. A failed call throws inside the script; nothing
is run a second time. Disconnecting a connector, a failed connection or revoked
credentials withdraw that connector's tools from scripts at once, and Reconnect
works as before. Approving `code60_execute` approves the whole script; its inner
calls are not asked about one by one. When Code60 asks a person, the request shows
the script in full, in the chat and in the Inbox, under a heading that says the
answer covers every tool call the script makes. The script is held in memory for
that request only: after a restart a request that is still waiting shows the
tool's name instead. The Code60 Agent asks before each script unless its
permission policy is `auto`; its other connector tools run without asking, as
before.

## Credentials and trust

Literal bindings are explicitly non-secret. Credential references remain unverified
in phase 5 and block connection until secure authentication is available. Moving a
definition copies neither credentials nor approval. Providers receive ephemeral
connector capabilities, never upstream commands, URLs or credentials. Browser detach
cancels page-owned tests/decisions but preserves approved work; Stop/replacement and
backend shutdown revoke capabilities and drain owned cleanup. Reconnect creates
fresh authority. A failed or uncertain call must be reviewed, never silently replayed.
With Code Mode on, the provider receives one capability for the script server and
none for the connectors behind it; a script's calls pass the same session, turn and
connection checks as direct calls.

## MCP activity attribution

Identified MCP tool calls show an **MCP** badge and provider-reported server name
in orchestration, worker and manual chat activity, including saved history.
The Events table has a sortable, filterable **Server** column. An explicitly
identified MCP call with no usable server name shows `Unknown` in that column and
`Unknown server` on its badge; other events leave the column blank.

A Code Mode script's own tool calls are the exception to "provider-reported".
The provider only sees one `code60_execute` call, so Code60 records each call the
script makes itself, as a `scriptCall` event written when the call starts and
again when it ends. It names the server and tool Code60 called and how the call
ended, never its arguments or result. In chat and worker activity the calls are
listed under the script's step, and in the Events table their **Server** column
shows the server Code60 called. A call is listed under its script when Code60 can
tell which `code60_execute` call ran it; when it cannot (two scripts open at once
from a provider that does not send the script), the call still appears, as a step
of its own. History saved before this change has no such events.

ACP adapters do not all expose this information. Code60 supports structured
programmatic names using Claude's `mcp__<server>__<tool>` convention (the ACP
`name` field or `_meta.claudeCode.toolName`), the Claude adapter's
`_meta.jetbrains.air.mcp` object, and its explicit `_meta.is_mcp_tool_call`
marker. Antigravity sends no metadata, so two forms are read in Antigravity
sessions only. A tool it loads on demand is called through its `call_mcp_tool`
tool. That call's `ServerName` and `ToolName` are the envelope of `call_mcp_tool`
itself, not arguments of the called tool: those sit beside them under `Arguments`
and are never read. A tool it loads up front is named `mcp_<server>_<tool>`, which
marks the call but cannot name the server, because a server name may contain an
underscore, so its badge reads `Unknown server`. Server names may be
normalized by the provider rather than exactly
matching config keys. Titles, tool arguments and configured server lists are
never used to guess attribution. Older history without metadata stays unlabelled.
This metadata does not prove that a server connected or a task succeeded, and it
grants no permission, with two exceptions: Code60 answers a permission request
itself when the reported server and tool are its own codebase search or a review's
own file tools. Only the marker and server name are added to typed events,
not server definitions. Raw ACP events retain the provider's original payload
under the existing transcript rules.

## Orchestrator commands

Start a project chat message with the built-in `$create-command`, followed by instructions
for the command you want. For example, `$create-command Make a review command that
checks changes for bugs.` The bundled prompt guides the agent to infer the fields,
ask for missing details, and use the creation tool without executing the saved
prompt. It is available in the dollar-command picker without adding a database row; a saved
command with the same name takes precedence.

Ask the desktop orchestrator to create a reusable command. Its
`code60_create_command` tool takes `name` (without `$`), `title`, optional
`description`, and `prompt`. It saves immediately in the connected database,
shared across projects, and returns the saved command. It does not run the prompt.
Use `$name` at the start of a project orchestrator message to invoke it.

Names use 1–64 lowercase letters, digits or hyphens, starting with a letter or
digit. Titles are single-line and at most 120 characters, descriptions at most
500, and prompts nonempty and at most 100,000. A database holds at most 200 commands.
The tool is create-only: duplicate names fail rather than overwrite. Edit or delete
commands in Command Builder. Workers and CLI runs do not receive this capability.

## Campaign tools

The Work Owner of a campaign has five more tools. Other project chats are not offered them,
and Relay, Custom Assistants, workers and other chats are refused. The campaign comes from
the session Code60 keeps, never from the call.

| Tool | What it does |
| --- | --- |
| `code60_tasks` | Lists, reads, creates and changes the campaign's tasks, and claims, releases or assigns a task's owner. |
| `code60_workspace` | Lists, searches, reads, writes and moves the campaign's files, and names the campaign. |
| `code60_ask_person` | Asks the person a question, or shows a file to approve, disagree with or change. |
| `code60_deliver` | Pushes a branch, and opens, edits, updates or merges its pull request, within the person's limits. |
| `code60_review` | Starts an independent review of one committed branch. |

A Work Owner can also pass `campaignTask` to `code60_dispatch_agent`, which links the
subagent to that task.

### Side chats

A campaign's side chat is a chat for the person's ad hoc work. Its role is `side-chat`: it
has a campaign assistant's tools without the four schedule tools, and it names a task in
`campaignTask` for each subagent. It can message only its own Work Owner.

Relay and a Work Owner ask for one with `code60_change_assistant` and action
`create_side_chat`, giving only `campaign`; a Work Owner names only its own campaign. Any
name, instructions, provider, model or schedule is refused. The call shows the person a card
and creates nothing until they press Create; the answer names the side chat and its address,
`side:<id>`. `code60_change_assistant` refuses any other action on a side chat, and
`code60_list_assistants` leaves side chats out. Only the person renames, archives or deletes
one. The catalog holds 64 assistants and side chats together, archived ones included.

### Campaign Home tab

`code60_open_campaign_home` opens the Campaign Home tab in the Chat Sidecar of the calling
agent's own chat, for that agent's own campaign. A campaign's Work Owner and assistants are
offered it with their other tools. A campaign's subagents, which have no other Code60 tool
server, get it from a one-tool server named `code60-campaign`. No chat outside a campaign is
offered it.

It takes no input, so no call can name a campaign or a chat, and it needs no confirmation.
It returns only one of these texts, never anything Campaign Home shows:

- `Opened the Campaign Home tab beside this chat.`
- `The Campaign Home tab was already open beside this chat.`
- `The Campaign Home tab could not be shown: no Code60 window answered.` Code60 waits ten
  seconds for its page to take the request.

It is refused, with no tab changed, when the chat belongs to no campaign or the campaign is
archived. It selects the tab in that chat's Sidecar only. A closed Sidecar is opened only
while that chat is the one on show; otherwise the tab is there when the person next shows the
chat. It cannot close a tab, open another kind of tab or read a tab.

## Messages between agents

Relay and Work Owners can message each other with `code60_send` and answer once with
`code60_reply`. The addresses are `relay` and `campaign:<id>`. Relay finds the ids with
`code60_list_campaigns`. A Work Owner and its own campaign's assistants (`assistant:<id>`)
and side chats (`side:<id>`) message one another the same way; they message no one else. A
message to an archived, deleted or other campaign's side chat is refused. `code60_tasks`
also takes `side:<id>` as a task's owner. A message is information for its receiver and grants no authority.

## Guided configuration management

Open **Integrations → MCP Servers**. Choose User, or an open project, then Add server.
Start blank, choose the optional pinned Playwright/Context7 template, or paste one
version-one server definition and review its fields. Choose a stable lowercase
server ID and an editable label. New definitions are saved disabled. Edit preserves
the existing enabled state. Enable/Disable controls apply to future connections.

Use argument rows for stdio and explicit non-secret literals or credential
references for environment/header bindings. References remain unverified; this
page never stores or resolves credentials. OAuth fields are registration metadata,
not a sign-in flow. Saving or viewing a template never launches its command or
contacts its endpoint. A future approved npx launch may download its package.

User configuration needs no database and writes to the dedicated configuration
folder's mcp.json. Project configuration writes to .code60/mcp.json in the canonical
open project. These files do not feed active agent sessions yet. The current
config.json loader remains unchanged during this intermediate phase.

Project entries shadow user IDs even while disabled or unapproved. Inherited
entries link to their user configuration. Remove previews any inheritance revealed;
Move previews source/destination, collisions and unverified references. It moves
no credentials or approvals. Closed repositories are not scanned.

Conflicts retain the draft; reload explicitly before saving against the new
revision. Invalid files and pending recovery block guided changes. Preserve evidence
and follow [configuration recovery](knowledge/operations/runbooks/mcp-storage.md). The direct
JSON editor, backup restore, reset and reviewed transaction recovery are described below.


## JSON editing, backups and reset

In Integrations → MCP Servers, choose **Servers** for immediate guided saves or **JSON**
for the dedicated file. JSON Save preserves valid text exactly; **Format JSON**
explicitly produces two-space indentation and a final newline. Invalid syntax,
duplicate keys and schema issues disable Save, including its keyboard shortcut.
Completion and validation run locally. Never paste secrets; use credential references.

Before guided edits or scope changes, choose Save, Discard or Cancel for dirty JSON.
Ordinary page navigation retains the draft and editor position in memory; browser
reload/close can lose it and shows a warning. Project close/replacement disables
submission until explicit reload/discard. External changes retain dirty text: use
**Compare saved and draft** to inspect the latest file, then explicitly discard
or revise your draft. Discard reads the latest file without writing or backing up.

**Restore backup** lists private preimages. Preview a valid, unpinned configuration
and confirm against both its reviewed identity and the current file revision. An
absent-file backup removes the dedicated file, revealing inheritance where applicable.
Malformed/pinned preimages remain recovery evidence. Failed operations retain drafts.

**Reset this configuration** clears only this configuration; project scope also offers
**Reset User and this project**. Review removed definitions, inherited User entries,
open-project effects and unsaved-draft loss before confirmation. Clearing User affects
other projects using User entries, without scanning closed repositories. Safe bounded
malformed originals can be reset or repaired in JSON; their exact bytes are backed up.
Unsafe/oversized originals remain blocked. Missing/empty targets are not rewritten.

Reset preserves other project files, unrelated settings, built-ins, credentials and
running agents/connections. Interrupted changes require reviewed Complete or
Roll back through **Configuration recovery**; preserve evidence and follow the
[MCP storage recovery](knowledge/operations/runbooks/mcp-storage.md) and [MCP runtime recovery](knowledge/operations/runbooks/mcp-runtime-auth.md). Runtime activation and
sign-in are described in this document.


## Credentials and sign-in

Credential bindings contain references, never secret values. Authentication controls
are human-only and never expose a credential-read API. Enter a value in the
transient authentication dialog; it clears on submission or dismissal. Select
**Persistent** for macOS Keychain or Linux Secret Service, or explicitly select
**Temporary** to keep it only in backend memory until restart or sign-out.
Locked/unavailable persistent storage blocks the operation; it never silently
becomes temporary storage or Linux keyutils. Unlock/configure the operating-system
store separately, or make a new explicit temporary choice.

Credentials bind this installation, canonical configuration source, server ID,
security-relevant definition, reference and account/grant. Label and enabled edits
do not rebind them. Commands, arguments, endpoint, bindings, registration and scopes
require review and new entry/authorization. Moving a definition transfers neither
credentials nor approval. An interrupted credential operation may require fresh
entry; an older stored version is never reactivated as a fallback.

For OAuth, select an advertised issuer, then review issuer, resource, scopes,
endpoints and registration before starting. Supply your own client ID and optional
client-secret reference, or use advertised per-installation dynamic registration.
A user-hosted HTTPS client-metadata URL requires **Metadata URL** client ID type
and server support; ordinary client IDs remain opaque even when they look like URLs.
Code60 does not host metadata or distribute a shared client registration. Discovery
is anonymous; private issuer destinations require explicit approval. MCP endpoints
may be explicitly configured local/LAN addresses, but credentials require HTTPS
except loopback. Application-private listeners and metadata-service addresses are
blocked. Transport-owned headers and OAuth/Authorization conflicts are rejected.

Continue authorization in the browser. The single-use loopback callback is bound
to the initiating page, configuration/revision and attempt, expires in five minutes,
and uses S256 PKCE and issuer/resource checks. Cancel, page detach, owner replacement
or shutdown invalidates pending attempts. Ordinary in-app navigation preserves
pending sign-in and JSON drafts. Completed temporary credentials survive navigation
and browser detach while the backend runs.

Sign-out revokes affected connection capabilities immediately, clears temporary
material, closes owned upstreams and attempts persistent removal and advertised
remote revocation. Local deletion and remote revocation have separate outcomes;
locked storage can leave **deletion uncertain**, with private tombstones preventing
reuse after restart. Explicitly retry cleanup after unlocking. Forgetting one
reference preserves other manual references but invalidates that server's OAuth
grant and closes its connections. Enablement and configuration are unchanged.
No business request is replayed after authentication failure. An uncertain refresh
requires explicit reauthorization. Reconnect remains an idle, reviewed action.

Native/package QA uses `npm run test:mcp:credentials` against the packaged tarball.
Linux requires a disposable private D-Bus and Secret Service (`dbus-run-session`,
`gnome-keyring-daemon`, `gdbus` for this QA harness); macOS uses only a unique
synthetic service/account namespace. The production helper needs no QA commands.
Never enumerate unrelated credentials or lock a shared service for a test.


## Troubleshooting and interrupted configuration writes

Use **Configuration recovery** in Integrations → MCP Servers to inspect pending writes.
Reopen all affected projects, review publication order and exact before/after
states, then explicitly confirm **Complete transaction** or **Roll back transaction**.
Moves complete destination first; combined resets publish User first; rollback
reverses publication. A User change affects other inheriting projects. Unknown
states, external edits, replaced project identities or corrupt evidence block
recovery. No force/lock deletion or automatic startup replay exists. Rollback may
restore a recorded malformed original; ordinary Restore backup still requires a
valid unpinned backup. Configuration recovery restores neither credentials nor
approval nor execution authority.

Your unsaved draft stays in memory throughout recovery. After success, compare
saved versus draft or explicitly reload. A failed/conflicting/uncertain result
retains both draft and evidence. **Check same recovery request** reads its recorded
outcome; a new reviewed decision uses a new request identity.

Errors show fixed codes/stages and next actions. Missing commands/arguments require
launch/prerequisite review; unsupported provider reconnect requires a new session;
expired credentials/access require sign-in/scope review; network/TLS/timeout/protocol
failures require server/network correction then explicit bounded **Test connection**.
No business call is replayed. Other available tools and the agent session stay usable.
**Verify cleanup** retries only retained revoked resources for the captured scope.
It does not reconnect, search/kill unrelated processes or clear locks; uncertainty
remains visible until verified.

**Review troubleshooting report** shows optional local counts and safe fixed status
metadata. **Copy safe report** copies only the reviewed allowlist; nothing is uploaded.
Validity, approval, authentication and connection health remain independent facts.
Definitions, labels/IDs, paths, endpoints, references, credentials, raw errors and
server output are excluded. Never share private transaction journals or backups as
diagnostic reports. See the [MCP runtime recovery runbook](knowledge/operations/runbooks/mcp-runtime-auth.md)
for failure-specific actions and stop/escalation conditions.
