# Persons (Actors)
developer = person "Developer" "Uses local browser UI and code60 CLI." "Person"
lanUser = person "LAN User" "Paired private-LAN browser user." "Person,LAN"

# External Systems
quickTunnel = softwareSystem "Cloudflare Quick Tunnels" "Temporary HTTPS endpoint and email verification for a Desktop link." "External"
acpProviders = softwareSystem "ACP Agent Harnesses" "External coding-agent CLIs and LLM clouds." "External"
openRouter = softwareSystem "OpenRouter" "LLM API used by the built-in Code60 Agent." "External"
github = softwareSystem "GitHub" "Pull requests, issues, and CI checks of an open project's origin repository." "External"
externalMcp = softwareSystem "External MCP Servers" "User/project stdio, HTTP, and OAuth servers." "External"
chromeBrowser = softwareSystem "Chrome (Playwright)" "Automated browser via Playwright MCP." "External"
osSecretStore = softwareSystem "OS Secret Store" "macOS Keychain or Linux Secret Service." "External"
localGit = softwareSystem "Local Git & Workspaces" "Host repositories and approved folders." "External"
registries = softwareSystem "Package Registries" "npm, GitHub Releases, CDNs, Docker Hub." "External"
