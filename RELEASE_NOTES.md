# Code60 v1.0.0-alpha.29

**Use `$` for Code60 project commands.** Type `$plan` to ask for a plan. The `/` menu now shows commands from the agent.

## Chats and workers

- Type `/` at the start of a project, Relay or worker message to see the commands the current agent offers. When you send the message, Code60 passes the command and its arguments directly to the agent.
- Expand a chat step to inspect file changes, tool output and file locations when the agent supplies them. Follow a file link to the line in your project. The preview cannot change files.
- Open **Settings → Data Viewer → Sessions → Worker slots** to see which workers hold slots, why others wait and why a request failed.
- If a memory handoff stalls, Code60 retries with smaller parts when possible. It also accepts checkpoints that omit optional lists and avoids repeating automatic timeout warnings.

## Providers

- Campaign Manager can find its tools again with GitHub Copilot CLI 1.0.129.
- Code60 checks its private provider installations at startup and before launch. It installs newer versions alongside the previous copies. System installations and custom commands stay under your control.

## Remote access preview

- In **Settings → Remote Access (Beta) → Internet access**, start a temporary Desktop link. Keep Code60 running and the computer awake. Links last up to 12 hours.
- By default, the first browser can pair with the Cloudflare email PIN alone. Clear **Let the first browser pair with just the email PIN** to require Desktop approval or a one-time key. Anyone who pairs can control files, tools and the terminal.
- Code60 Server offers a separate preview for one owner on a private Linux x64 host. This release includes no public hosting service or AWS launch template.

## Compatibility

- **Breaking change to the project command menu.** Type `$` instead of `/` to find a Code60 command. Existing `$name` commands still work. Code60 passes `/name` through to the agent.
- **`product` and `gateway-protocol`** advance from `1.0.0-alpha.28` to `1.0.0-alpha.29` without a breaking protocol change. Reload any older browser tab after the upgrade.
- **`managed-providers`** moves GitHub Copilot CLI from `1.0.114` to `1.0.129`. This update preserves compatibility.
- **Server preview** introduces version 1 of `server-devices`, `server-device-cookie`, `server-operator-access`, `server-portable-storage`, `server-portable-bundle`, `cloud-operator-catalog`, `cloud-enrollment` and `server-aws-template`. These additions preserve compatibility.
- **`server-preview-images`** adds image digests for the alpha.28 base, NGINX and Caddy. These pins apply only to the new Server preview and preserve compatibility.
- Older readers ignore the new tool details in run events. Existing run formats stay the same.
