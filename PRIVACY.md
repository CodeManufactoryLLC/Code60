# Privacy Policy

Effective date: 12 December 2026

This policy explains what happens to your information when you use Code60, the application published by Code Manufactory LLC ("we", "us"). It covers the Code60 desktop app, the `code60` command-line tool, and the Docker image. It does not cover the AI providers, MCP servers, or other services you choose to connect to Code60; each of those has its own privacy policy.

The technical rules behind this policy are in [SECURITY.md](SECURITY.md). Where this page summarises a rule, the `SEC-*` identifier points to the full text.

## The short version

- Code60 runs on your computer. We do not run a Code60 server, and Code60 does not send your prompts, code, transcripts, usage data, or crash reports to us.
- Code60 has no analytics, advertising, or tracking. It does not use cookies.
- Your work is sent to the AI providers and services **you** connect. What they do with it is governed by their policies, not ours.
- Code60 keeps your records on your own disk. You control them, and you can delete them.

## 1. Information we receive

We do not receive information from the Code60 application. Specifically, Code60 does not send us:

- prompts, agent replies, transcripts, or tool output;
- source code, file contents, or file paths;
- usage statistics, feature telemetry, or performance data;
- crash reports or diagnostic logs;
- account details, device identifiers, or IP addresses.

We receive information only when you choose to contact us, for example by emailing [support@code60.dev](mailto:support@code60.dev), reporting a vulnerability, or opening an issue or pull request on our GitHub repository. We use what you send only to answer you and to improve Code60. Please do not include credentials, private prompts, or other sensitive data in reports (`SEC-3.1.7`, `SEC-5.2.4`). Issues and pull requests on GitHub are public and are also governed by GitHub's privacy statement.

## 2. Information Code60 stores on your computer

Code60 needs to remember your work so that you can review it, continue it, and recover from problems. All of this stays on the machine where Code60 runs, unless you copy it elsewhere.

Personal information Code60 can handle includes:

- anything you type into Code60 or that appears in your files, such as names, email addresses, or other details in prompts, code, and documents;
- your Git identity (the name and email in your Git configuration), which appears on the commits Code60 and your agents make;
- your GitHub account login and display name, if you connect GitHub;
- information about other people that is already in your repositories or on GitHub, such as commit authors and pull request comments (see section 8).

| What | Where | Contains |
| --- | --- | --- |
| Run records and transcripts | Inside your project's Git directory, or Code60's local state directory for non-Git work | Your prompts, agent messages, tool inputs and outputs, error output, and process details |
| Project and settings database | A local SQLite file | Project list, saved configurations, chats, reviews, and preferences |
| Diagnostic logs | Code60's local state directory (`logs`) | Fixed event names, codes, durations, and hashed identifiers; never prompts, transcripts, paths, or command arguments |
| Credentials | Your operating system's credential store (Keychain, Secret Service, or Windows Credential Manager) | Your OpenRouter key, GitHub sign-in, and MCP connector credentials, if you add them |
| Browser session token | The browser tab's session storage | A short-lived token that lets the Code60 page talk to its local backend |
| Page preferences | The browser's local storage for the Code60 page | Saved filters, table layouts, where you left off, and memory settings you edit |

Code60's own folders are:

| System | Settings | State, databases, logs, and installed providers |
| --- | --- | --- |
| Windows | `%APPDATA%\code60` | `%LOCALAPPDATA%\code60` |
| macOS and Linux | `~/.config/code60` | `~/.local/state/code60` and `~/.local/share/code60` |

Task worktrees are created in a `<repository>.worktrees` folder beside each repository.

Some details worth knowing:

- **Transcripts are yours and are kept until you delete them.** Code60 does not scrub, rewrite, or expire them on its own (`SEC-3.1.2`). They are not encrypted; Code60 makes the folders private to your user account, but anyone or anything with access to your account, your backups, or a copy of the files can read them (`SEC-3.1.1`).
- **Error output is partly redacted.** Code60 tries to remove common credential formats from stored error output (`SEC-3.1.3`). This is a safety net, not a guarantee, so avoid putting secrets in prompts or command arguments (`SEC-3.1.8`).
- **Diagnostic logs are short-lived.** They are kept for at most seven days and 20 MiB in total, and you can clear them from **System → Data Viewer → Logs** (`SEC-3.2.1`, `SEC-3.2.2`).
- **Credentials never leave the credential store in readable form.** The Code60 page can set or remove a key but can never read it back (`SEC-4.2.19`, `SEC-4.5.2`). If no credential store is available, Code60 asks before holding a credential in memory until the next restart.

## 3. Information sent to services you connect

Code60 is a tool for directing coding agents. To do that, it must pass your work to the services you set up. **Storing records locally does not mean your work stays local** (`SEC-4.1`).

Code60 sends information to a service only after you set that service up yourself: you choose a provider, add an MCP server, or connect GitHub, and you can remove each one again in Code60. Code60's own connections to GitHub, provider sign-in pages, and update and download servers use encrypted HTTPS. Connections that an agent or MCP server makes are controlled by that program and by the address you configure. Every service you connect can see your IP address, as any internet service can.

### 3.1 AI providers

When you run an agent, Code60 sends your prompts and the context the agent needs to that agent's program. The agent can then send prompts, repository content, and tool output to its provider. Code60 features that also involve your configured agent include search overviews (which can include excerpts of project files), memory extraction, and continuing a session (which can send a summary of earlier work).

Depending on which providers you set up, this may include Anthropic (Claude), OpenAI (Codex), Google (Antigravity), GitHub (Copilot), Factory (Droid), Amazon (Kiro), OpenCode, and OpenRouter (for the built-in Code60 Agent). Each provider decides how it stores, retains, and uses your data, including whether it trains on it. Please review each provider's policy before you use it (`SEC-4.1.1`). Code60's provider setup tells you what it sends before you choose a provider, and you can disconnect a provider at any time in **Integrations → Providers**.

Signing in to a provider happens with that provider directly. Code60 only opens the provider's fixed sign-in pages (`SEC-4.2.4`, `SEC-4.2.13`).

### 3.2 MCP connectors

If you add an MCP server, Code60 lets your agents call its tools. Those calls, and whatever data they carry, go to that server. Only connect servers you trust (`SEC-4.3.7`). The form for adding a server says this, and you can remove a server at any time in **Integrations → MCP Servers**.

### 3.3 GitHub

If you connect Code60 to GitHub, Code60 talks to `api.github.com` on your behalf to read pull requests, issues, and checks for your projects, and to make the specific changes you ask for or approve (`SEC-4.5.4`). The GitHub page says this before you connect, and you can disconnect at any time in **Integrations → GitHub**. GitHub sign-in uses the Code60 GitHub App's device flow, and that sign-in is the only GitHub credential Code60 keeps; Code60 holds no secret for that app (`SEC-4.5.10`). Its token is sent only to GitHub: to `api.github.com`, and to `github.com` when a Factory you turned on pushes a finished build's branch (`SEC-4.5.3`, `SEC-4.5.11`). As with any GitHub App, GitHub's own terms govern what it shares with the app's owner.

If you turn on a project's Factory, Code60 pushes its branches to your `origin` remote using your own Git credentials (`SEC-4.5.11`).

### 3.4 Downloads during setup

When you install a provider from inside Code60, Code60 downloads a fixed release of that provider's program from its publisher (for example the npm registry, Google Cloud Storage, or Kiro's download server). Those servers see an ordinary download request, including your IP address.

## 4. Updates

The desktop app contacts GitHub Releases when you choose **Check for updates…** or run it with `--update`, and, only if you turn on **Check for updates automatically** in its menu (off by default), shortly after it starts and about once a day to read release metadata (`SEC-4.4.4`). GitHub sees that request like any download. Builds that cannot verify an update, source checkouts, and `deb` installs make no update requests at all (`SEC-4.4.6`). Docker users update by pulling a newer image.

## 5. Remote Access and LAN use

Remote Access lets other devices on your private network use your Code60. It is off by default, and each device must enter a one-time pairing code (`SEC-1.4.2`, `SEC-1.4.5`). Traffic on your network is not encrypted in this beta, so only turn it on for networks you trust (`SEC-1.4.4`). A paired device can see and do everything you can in Code60.

## 6. Contributor telemetry

Code60 includes a development aid for people working on Code60 itself. It is off unless the environment variable `CODE60_DEV_TELEMETRY=1` is set; no setting in the app can turn it on (`SEC-3.3.1`). When on, it writes a detailed local record, which can include prompts and paths, to a private folder on that computer. It is never sent anywhere (`SEC-3.3.5`).

## 7. Your choices and control

Because your Code60 data lives on your computer, you control it directly:

- **See it:** run records, transcripts, and logs are ordinary files, and Code60's Data Viewer shows them.
- **Delete it:** delete run directories, clear diagnostic logs in the app, forget projects, or remove Code60's state directory and database.
- **Remove credentials:** remove keys and sign-ins from the Providers and GitHub pages, or from your operating system's credential store. Removing a provider from Code60 does not sign you out of it (`SEC-4.2.8`, `SEC-4.2.22`); to fully disconnect, sign out with the provider too.
- **Limit what leaves your machine:** choose which providers, MCP servers, and integrations to connect, and review each one's policy.
- **Remove everything:** uninstalling Code60 removes the program but keeps your data, so a later install can pick up where you left off. To remove the data too, delete Code60's folders listed in section 2 after uninstalling, and remove the entries whose names start with `code60` from your credential store (on Windows, Credential Manager). Run records kept inside your repositories' Git directories (`code60/runs`) and task worktrees stay until you delete them.

For data held by a provider, MCP server, or GitHub, contact that service directly. We cannot see, export, or delete it for you.

If you run Code60 for other people (for example in a shared container), you are responsible for that deployment and for telling those people how their information is handled.

## 8. Information about other people

Your repositories, documents, and GitHub projects can contain information about other people, such as commit authors, reviewers, and issue commenters. Code60 reads that information only with your own access, shows it to you, and passes it to the services you connect only as part of the work you ask for. Code60 does not publish it anywhere. If you work with other people's personal information, you are responsible for having the right to do so and for choosing services that handle it appropriately.

## 9. Location, sensitive data, and advertising

Code60 does not use your device's location. It does not ask for health, financial, or other highly sensitive information; do not put such information in prompts unless the providers you use are suitable for it. Code60 shows no advertising and does not use an advertising identifier.

## 10. Children

Code60 is a developer tool and is not directed at children under 13, or under the age that applies where you live. We do not knowingly collect information from children. If you believe a child has sent us personal information, contact us and we will delete it.

## 11. Your rights and the law

We handle information in line with the data protection and privacy laws that apply to us. Because Code60 does not send us your data, the information it stores is on your own device, and you can see, change, export, or delete it yourself as section 7 describes. For information we do hold, such as emails you send us, you can ask us to show it to you, correct it, or delete it by writing to the address below. We will answer within the time the law requires. You may also have the right to complain to your local data protection authority.

## 12. Changes to this policy

We will update this page when Code60's handling of information changes, and change the effective date at the top. Changes are recorded in this repository's history, so you can see exactly what changed and when.

## 13. Contact

Code Manufactory LLC
[support@code60.dev](mailto:support@code60.dev)

Use this address for privacy questions and requests, and to report inappropriate content generated by an AI agent in Code60.
