# Level 3 Components inside Code60 Gateway (aligned 1:1 with test/boundaries.test.ts)
gatewayTransport = component "Gateway Transport" "HTTP/SSE, auth, LAN, MCP broker, OAuth." "src/gateway" {
    properties {
        src_module "gateway"
        code_path "src/gateway"
    }
}

applicationHost = component "Application Host" "Projects, Relay, MCP, workflows, terminals." "src/application" {
    properties {
        src_module "application"
        code_path "src/application"
    }
}

coreDomain = component "Core Domain" "Execution kernel, runs, policy, WorkflowEngine." "src/core" {
    properties {
        src_module "core"
        code_path "src/core"
    }
}

searchIndexing = component "Search" "Embedding chunking and ranking, codebase search." "src/search" {
    properties {
        src_module "search"
        code_path "src/search"
    }
}

usageAccounting = component "Usage" "UsageStore, token estimates, usage reports." "src/usage" {
    properties {
        src_module "usage"
        code_path "src/usage"
    }
}

debuggerDomain = component "Debugger" "Debug cases and the escalation ladder." "src/debugger" {
    properties {
        src_module "debugger"
        code_path "src/debugger"
    }
}

scheduler = component "Scheduler" "1s tick loop, lanes, headless prompt runs." "src/automation" {
    properties {
        src_module "automation"
        code_path "src/automation"
    }
}

acpAndMcpAgents = component "ACP & MCP Agents" "ACP client SDK and MCP transports." "src/agents" {
    properties {
        src_module "agents"
        code_path "src/agents"
    }
}

gitAdapter = component "Git Adapter" "Worktrees, diffs, snapshots, repo setup." "src/git" {
    properties {
        src_module "git"
        code_path "src/git"
    }
}

platformLayer = component "Platform" "Processes, services, guarded FS, PTYs." "src/platform" {
    properties {
        src_module "platform"
        code_path "src/platform"
    }
}

bridgeContract = component "Bridge Contract" "Typed ApplicationClient RPC contract." "src/bridge" {
    properties {
        src_module "bridge"
        code_path "src/bridge"
    }
}

# Not a src/ module: the part of src/application every automatic message goes through (KB-ARCH-009).
conversationMailbox = component "Conversation Mailbox" "Route table, postAutomatic, lasting store and deliverer: the one path for automatic messages." "src/application/mail, src/application/mailbox*.ts" {
    properties {
        code_path "src/application/mail"
    }
}

sharedContracts = component "Shared Contracts" "Zod schemas, prompts, capabilities." "src/contracts" {
    properties {
        src_module "contracts"
        code_path "src/contracts"
    }
}

# Module dependency edges matching test/boundaries.test.ts ALLOWED
gatewayTransport -> applicationHost "Dispatches RPCs"
gatewayTransport -> scheduler "Runs scheduler"
gatewayTransport -> acpAndMcpAgents "Injects MCP transports"
gatewayTransport -> coreDomain "Config and runs"
gatewayTransport -> usageAccounting "Usage store"
gatewayTransport -> bridgeContract "Validates RPCs"
gatewayTransport -> sharedContracts "Uses schemas"
gatewayTransport -> platformLayer "Locks, LAN, status"

applicationHost -> coreDomain "Runs and workflows"
applicationHost -> scheduler "Manages schedules"
applicationHost -> searchIndexing "Chunks and ranks"
applicationHost -> usageAccounting "Reads usage"
applicationHost -> debuggerDomain "Cases and ladder"
applicationHost -> bridgeContract "Implements client"
applicationHost -> platformLayer "Processes and FS"

scheduler -> coreDomain "Executes runs"
scheduler -> searchIndexing "Search permission"
scheduler -> sharedContracts "Schedule schemas"
scheduler -> platformLayer "CAS state and procs"

coreDomain -> acpAndMcpAgents "Drives ACP sessions"
coreDomain -> gitAdapter "Worktrees and diffs"
coreDomain -> sharedContracts "Domain schemas"
coreDomain -> platformLayer "Procs and storage"

searchIndexing -> coreDomain "Run event types"
searchIndexing -> acpAndMcpAgents "Permission types"
searchIndexing -> sharedContracts "Search schemas"
usageAccounting -> sharedContracts "Usage schemas"
usageAccounting -> platformLayer "Private storage"
debuggerDomain -> sharedContracts "Debug schemas"

acpAndMcpAgents -> sharedContracts "Protocol schemas"
acpAndMcpAgents -> platformLayer "Process groups"

gitAdapter -> platformLayer "Spawns git CLI"
bridgeContract -> sharedContracts "Shared schemas"
bridgeContract -> coreDomain "Domain types"
bridgeContract -> searchIndexing "Source types"

# Automatic messages (KB-ARCH-009): every route source posts to the mailbox, and only the mailbox's
# deliverer turns mail into a conversation turn. No route source sends to a conversation itself.
applicationHost -> conversationMailbox "Posts worker results, stall notices, schedule runs, plans, feedback, Work Owner items, workflow questions, Debugger briefs"
conversationMailbox -> sharedContracts "Reads MAIL_ROUTES"
conversationMailbox -> coreDomain "Delivers each batch as one automatic turn"
