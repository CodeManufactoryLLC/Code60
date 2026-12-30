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
            containerInstance code60.memoryWorker
            containerInstance code60.ptyHelper
            containerInstance code60.embeddingModel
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
        deploymentNode "Optional outbound tunnel" "Runs only while a local owner shares Desktop." "cloudflared" {
            containerInstance code60.tunnelHelper
        }
        deploymentNode "Packaged Backend" "resources/backend run by resources/node (Node 24.22.0) as an owned process." "Node 24" {
            containerInstance code60.gateway
            containerInstance code60.mcpSidecar
            containerInstance code60.mcpAdapter
            containerInstance code60.memoryWorker
            containerInstance code60.credentialHelper
            containerInstance code60.ptyHelper
            containerInstance code60.embeddingModel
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

deploymentEnvironment "PrivateServer" {
    deploymentNode "Owner device" "HTTPS and paired tab. Remote users also present a client certificate." "Web browser" {
        containerInstance code60.browserSpa
    }
    deploymentNode "Private Server" "One owner per Compose installation. The VPS profile adds managed TLS and password authentication at the edge." "Linux x64" {
        infrastructureNode "HTTPS proxy" "Only published listener. Remote mode checks client certificates before proxying over the private bridge." "NGINX or Caddy"
        infrastructureNode "Operator console" "Signs one-time management challenges with the installation key through Docker exec." "Private CLI"
        deploymentNode "Server container" "Gateway port 6060 is internal. The operator requests codes with docker compose exec." "Node 24" {
            containerInstance code60.gateway
            containerInstance code60.managementCli
            containerInstance code60.mcpSidecar
            containerInstance code60.mcpAdapter
            containerInstance code60.memoryWorker
            containerInstance code60.code60Agent
            containerInstance code60.ptyHelper
            containerInstance code60.embeddingModel
        }
        deploymentNode "External home volume" "Private database, device hashes and campaign state under /home/node." "Docker Volume" {
            containerInstance code60.projectDb
            containerInstance code60.memoryDb
            containerInstance code60.opsStores
            containerInstance code60.recordsAndLogs
            containerInstance code60.configAndMcpState
        }
        infrastructureNode "Storage administration" "Isolated one-shot service locks stopped volumes for export or restore." "Node 24, no network"
        infrastructureNode "Operator control volume" "Identity, maintenance flag and receipts. Read-only at runtime." "Docker Volume"
        infrastructureNode "Encrypted transfer" "Operator-held backup, with recovery key supplied separately." "Portable bundle v1"
        infrastructureNode "External projects volume" "Server repositories mounted at /workspaces." "Docker Volume"
    }
}

deploymentEnvironment "AwsServer" {
    deploymentNode "Owner device" "Authenticated browser." "Browser" {
        containerInstance code60.browserSpa
    }
    deploymentNode "Operator AWS account" "Single-owner CloudFormation stack." "AWS" {
        infrastructureNode "Public DNS and certificate" "Alias under an existing delegated zone." "Route 53 and ACM"
        infrastructureNode "Owner authentication" "Invitation and software-token MFA guard all browser traffic." "Cognito"
        infrastructureNode "Installation" "Check zone and run a versioned bootstrap. Administration uses Session Manager." "Lambda and Systems Manager"
        deploymentNode "Dedicated VPC" "Two public subnets, one private subnet." "VPC" {
            infrastructureNode "HTTPS edge" "Public HTTPS sign-in with optional IPv4 restriction. Only authenticated requests reach the private host." "Application Load Balancer"
            infrastructureNode "NAT" "Outbound registry, Git and provider access." "NAT Gateway"
            deploymentNode "Private EC2 writer" "No SSH listener or public IP. Enforce metadata isolation." "Amazon Linux 2023" {
                infrastructureNode "Host proxy" "Forwards private TLS to the loopback gateway. Excludes authentication headers." "NGINX"
                deploymentNode "Server image" "Same pinned Linux x64 image as Compose." "Docker" {
                    containerInstance code60.gateway
                    containerInstance code60.managementCli
                    containerInstance code60.mcpSidecar
                    containerInstance code60.mcpAdapter
                    containerInstance code60.memoryWorker
                    containerInstance code60.code60Agent
                    containerInstance code60.ptyHelper
                    containerInstance code60.embeddingModel
                }
            }
            deploymentNode "Retained data disk" "Home, repositories, operator state and transfer directory. Only the operator can change control records." "Encrypted gp3" {
                containerInstance code60.projectDb
                containerInstance code60.memoryDb
                containerInstance code60.opsStores
                containerInstance code60.recordsAndLogs
                containerInstance code60.configAndMcpState
            }
        }
        infrastructureNode "Recovery points" "Retained EBS snapshots of the data volume." "Data Lifecycle Manager"
    }
}

deploymentEnvironment "CloudCompatibility" {
    deploymentNode "Verified owner" "Private TLS route to their own installation." "Browser" {
        containerInstance code60.browserSpa
    }
    deploymentNode "Trusted operator" "Administration over authenticated Docker contexts." "Private workstation" {
        infrastructureNode "Fleet operator" "Reserves a dedicated engine and drives portable storage commands." "Node CLI"
        infrastructureNode "Private catalog" "Operator signing keys, installation identities and transfer phases." "SQLite"
        infrastructureNode "Enrollment listener" "Issues a short-lived proof after checking the client certificate, origin and installation." "Loopback mutual TLS"
    }
    deploymentNode "Dedicated owner VM" "Repeat for each owner. Bound the VM disk and isolate administration." "Linux" {
        infrastructureNode "HTTPS edge" "Client CA unique to the owner. Only loopback is published." "Caddy"
        deploymentNode "Portable Server" "Isolated internal bridge with no outbound route. CPU, memory and process limits." "Docker" {
            containerInstance code60.gateway
            containerInstance code60.managementCli
            containerInstance code60.mcpSidecar
            containerInstance code60.mcpAdapter
            containerInstance code60.memoryWorker
            containerInstance code60.code60Agent
            containerInstance code60.ptyHelper
            containerInstance code60.embeddingModel
        }
        deploymentNode "Per-owner volumes" "Private home and repositories. Read-only control record for the writer." "Docker volumes" {
            containerInstance code60.projectDb
            containerInstance code60.memoryDb
            containerInstance code60.opsStores
            containerInstance code60.recordsAndLogs
            containerInstance code60.configAndMcpState
        }
        infrastructureNode "Offline transfer" "Encrypted bundle for an independent PrivateServer installation." "Docker volume"
    }
}
