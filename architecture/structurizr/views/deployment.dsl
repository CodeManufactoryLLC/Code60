deployment code60 "NativeHost" "deploy-native" "macOS arm64 and Linux x64 host running the backend from source as a foreground process." {
    include *
    autoLayout lr
}

deployment code60 "DockerContainer" "deploy-docker" "Containerized Linux x64 Docker deployment (mjholliday/code60 on port 6060)." {
    include *
    autoLayout lr
}

deployment code60 "DesktopPackage" "deploy-desktop" "Unsigned Electron desktop package: shell, packaged backend and bundled Node.js." {
    include *
    autoLayout lr
}

deployment code60 "PrivateServer" "deploy-server" "Portable Server with paired browsers, a TLS proxy and offline storage administration." {
    include *
    autoLayout lr
}

deployment code60 "AwsServer" "deploy-aws-server" "Code60 Server in the operator's AWS account." {
    include *
    autoLayout lr
}

deployment code60 "CloudCompatibility" "deploy-cloud" "Private operator and one dedicated Server deployment per owner." {
    include *
    autoLayout lr
}
