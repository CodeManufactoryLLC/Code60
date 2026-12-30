#!/usr/bin/env bash
# Run on a dedicated x86-64 Linux VPS from a trusted Server checkout.
set -euo pipefail
umask 077
root=/etc/code60-vps
command_path=/usr/local/sbin/code60-server
fail(){ echo "$*" >&2; exit 1; }
[[ $EUID == 0 && $(uname -sm) == "Linux x86_64" && -d /run/systemd/system ]] ||
  fail "Run with sudo on a dedicated x86-64 Linux server with systemd."
[[ ! -e $root && ! -e $command_path && ! -L $command_path && ! -e /etc/code60 ]] ||
  fail "An installation already exists. Use sudo code60-server status or follow portable recovery."
for unit in /etc/systemd/system/code60-backup.{timer,service}; do
  [[ ! -e $unit && ! -L $unit ]] || fail "Backup units already exist."
done
cd "$(dirname "$0")/../../.."
read -rp 'Public hostname pointing to this server (e.g. code60.example.org): ' domain
[[ ${#domain} -le 253 && $domain =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ && $domain != *.localhost ]] || fail "Use a dedicated lowercase public DNS name."
getent ahostsv4 "$domain" >/dev/null || fail "Set the DNS A record first."
echo "This installs Docker if missing, publishes TCP 80 and 443 through Docker, requests a public certificate and schedules nightly backups with a brief pause."
echo "Allow those ports in the provider firewall. Keep SSH restricted. Docker port publishing can bypass host firewall rules."
read -rp 'Install on this dedicated host? [y/N] ' consent
[[ $consent == y || $consent == Y ]] || exit 1
unset DOCKER_HOST DOCKER_CONTEXT COMPOSE_FILE COMPOSE_PROJECT_NAME
if ! docker compose version >/dev/null 2>&1; then
  grep -q '^ID=ubuntu$' /etc/os-release || fail "Install Docker Engine and Compose v2.24.4 or newer, then retry."
  (umask 022; apt-get update && apt-get install -y docker.io docker-compose-v2 openssl curl)
fi
for tool in openssl curl flock; do command -v "$tool" >/dev/null || fail "Install $tool and retry."; done
systemctl enable --now docker
[[ $(docker context inspect --format '{{.Endpoints.docker.Host}}') == unix:///var/run/docker.sock ]] || fail "Use the local Docker engine."
project=code60-vps
for v in home projects control certificates proxy-config; do
  if docker volume inspect "$project-$v" >/dev/null 2>&1 || docker volume inspect "${project}_$v" >/dev/null 2>&1; then
    fail "Existing storage detected. Follow portable recovery."
  fi
done
edge=$(sed -n 's/^    image: //p' docker/server/remote.yaml)
[[ $edge =~ ^caddy:.*@sha256:[0-9a-f]{64}$ ]] || fail "Missing pinned proxy image."
docker pull "$edge"
if [[ -n ${1:-} ]]; then
  [[ $1 =~ ^[a-z0-9./_-]+@sha256:[a-f0-9]{64}$ ]] || fail "Supply a release pinned by digest."
  docker pull --platform linux/amd64 "$1"
  image=$(docker image inspect "$1" --format '{{.Id}}')
else
  image=$(docker build --platform linux/amd64 -q -f docker/server/Dockerfile .)
fi
[[ $image =~ ^sha256:[a-f0-9]{64}$ ]] || fail "Server build failed."
mkdir -m 700 "$root"
trap 'echo "Setup stopped. Preserve /etc/code60-vps and its volumes. See the setup recovery guide." >&2' ERR
cp docker/server/{compose.yaml,operations.sh} docker/server/vps/{Caddyfile,edge.yaml,code60-server} "$root/"
cd "$root"
chmod 700 code60-server
openssl genpkey -algorithm ED25519 -out operator.pem
public=$(openssl pkey -in operator.pem -pubout -outform DER | openssl base64 -A)
openssl rand -hex 32 >recovery.key
openssl rand -hex 20 >password
hash=$(docker run --rm -i --network none "$edge" caddy hash-password <password)
[[ $hash == \$2* ]] || fail "Could not protect the login."
printf 'project=%q\nCODE60_DOMAIN=%q\nCODE60_OPERATOR_PUBLIC_KEY=%q\nCODE60_HASH=%q\nCODE60_SERVER_IMAGE=%q\nCODE60_EDGE_IMAGE=%q\n' "$project" "$domain" "$public" "$hash" "$image" "$edge" >settings
mkdir backups
chown 1000:1000 backups
for v in home projects control; do docker volume create "$project-$v" >/dev/null; done
ln -s "$root/code60-server" "$command_path"
(
  set -a
  # shellcheck source=/dev/null
  source ./settings
  export CODE60_ORIGIN="https://$domain" CODE60_HOST_PORT=443 CODE60_SERVER_IP=127.0.0.1
  export CODE60_TLS_KEY="$root/Caddyfile" CODE60_TLS_CERT="$root/Caddyfile"
  docker compose --env-file /dev/null -p "$project" -f compose.yaml -f edge.yaml run --rm -T --no-deps storage init first-install
)
"$command_path" start
cat >/etc/systemd/system/code60-backup.service <<'UNIT'
[Unit]
Description=Back up Code60 Server
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/code60-server backup
UNIT
cat >/etc/systemd/system/code60-backup.timer <<'UNIT'
[Unit]
Description=Nightly encrypted Code60 backup
[Timer]
OnCalendar=*-*-* 03:00:00
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now code60-backup.timer
trap - ERR
echo "Keep /etc/code60-vps/recovery.key safe off this server. Copy encrypted backups off-site."
if ! curl --silent --retry 12 --retry-all-errors --retry-delay 5 --max-time 10 --output /dev/null --write-out '%{http_code}' "https://$domain/api/connection" | grep -qx 401; then
  fail "Server started but HTTPS login is unverified. Check DNS and ports 80/443. Run sudo code60-server login after resolving."
fi
"$command_path" login
