# Deployment Environment 1: macOS arm64 / Linux x64 host running from source
deploymentEnvironment "NativeHost" {
    deploymentNode "Developer Machine" "macOS arm64 or Linux x64 (Node 24)." "macOS / Linux" {
        deploymentNode "Local Browser" "http://127.0.0.1:<port>" "Web Browser" {
            containerInstance code60.browserSpa
        }
        deploymentNode "Local Terminal" "node dist/management/main.js" "zsh / bash" {
            containerInstance code60.managementCli
        }
        deploymentNode "Backend Process" "Foreground node dist/gateway/main.js; no OS service." "Node 24" {
            containerInstance code60.gateway
            containerInstance code60.mcpSidecar
            containerInstance code60.mcpAdapter
            containerInstance code60.ragWorker
            containerInstance code60.decisionWorker
            containerInstance code60.memoryWorker
            containerInstance code60.credentialHelper
            containerInstance code60.ptyHelper
        }
        deploymentNode "Private Local Storage" "Mode 0700/0600 XDG directories." "APFS / ext4" {
            containerInstance code60.projectDb
            containerInstance code60.memoryDb
            containerInstance code60.opsStores
            containerInstance code60.recordsAndLogs
            containerInstance code60.configAndMcpState
            containerInstance code60.embeddingModel
            containerInstance code60.decisionModel
        }
    }
    deploymentNode "Trusted LAN Device" "Optional Remote Access (Beta) browser." "Web Browser" {
        containerInstance code60.browserSpa
    }
}

# Deployment Environment 2: Docker Container (mjholliday/code60)
deploymentEnvironment "DockerContainer" {
    deploymentNode "Docker Host" "Publishes 127.0.0.1:6060:6060." "macOS / Linux" {
        deploymentNode "Host Browser" "http://127.0.0.1:6060" "Web Browser" {
            containerInstance code60.browserSpa
        }
        deploymentNode "Container: mjholliday/code60" "Debian 12 + Node 24.22.0 + tini. Optional OPENROUTER_API_KEY is taken from the environment at startup and held in memory." "Docker (linux/amd64)" {
            containerInstance code60.gateway
            containerInstance code60.managementCli
            containerInstance code60.mcpSidecar
            containerInstance code60.mcpAdapter
            containerInstance code60.ragWorker
            containerInstance code60.decisionWorker
            containerInstance code60.memoryWorker
            containerInstance code60.ptyHelper
            containerInstance code60.embeddingModel
            containerInstance code60.decisionModel
        }
        deploymentNode "Volume: code60-home" "Persistent /home/node state." "Docker Volume" {
            containerInstance code60.projectDb
            containerInstance code60.memoryDb
            containerInstance code60.opsStores
            containerInstance code60.recordsAndLogs
            containerInstance code60.configAndMcpState
        }
    }
}

# Deployment Environment 3: Desktop package (unsigned; macOS arm64, Linux x64, Linux arm64)
deploymentEnvironment "DesktopPackage" {
    deploymentNode "User Machine" "macOS arm64 or Linux x64/arm64." "macOS / Linux" {
        deploymentNode "Code60 Desktop App" "Electron 45; app.asar holds only the bundled shell." "Electron" {
            containerInstance code60.desktopShell
            containerInstance code60.browserSpa
        }
        deploymentNode "Packaged Backend" "resources/backend run by resources/node (Node 24.22.0) as an owned process." "Node 24" {
            containerInstance code60.gateway
            containerInstance code60.mcpSidecar
            containerInstance code60.mcpAdapter
            containerInstance code60.ragWorker
            containerInstance code60.decisionWorker
            containerInstance code60.memoryWorker
            containerInstance code60.credentialHelper
            containerInstance code60.ptyHelper
            containerInstance code60.embeddingModel
            containerInstance code60.decisionModel
        }
        deploymentNode "Private Local Storage" "Mode 0700/0600 XDG directories." "APFS / ext4" {
            containerInstance code60.projectDb
            containerInstance code60.memoryDb
            containerInstance code60.opsStores
            containerInstance code60.recordsAndLogs
            containerInstance code60.configAndMcpState
        }
    }
}
