deployment code60 "NativeHost" "deploy-native" "macOS arm64 and Linux x64 host running the backend from source as a foreground process." {
    include *
    autoLayout lr
}

deployment code60 "DockerContainer" "deploy-docker" "Containerized Linux x64 Docker deployment (mjholliday/code60 on port 6060)." {
    include *
    autoLayout lr
}
