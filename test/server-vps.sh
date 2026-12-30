#!/usr/bin/env bash
# Local TLS, no ACME, DNS changes, systemd units or public ports.
set -euo pipefail
umask 077
source_dir=$PWD/docker/server
test_root=$(mktemp -d)
project="c60vps-$(openssl rand -hex 6)"
image=${CODE60_TEST_SERVER_IMAGE:-"$project:test"}
if [[ -z ${CODE60_TEST_SERVER_IMAGE:-} ]]; then
  docker build --platform linux/amd64 -t "$image" -f docker/server/Dockerfile .
fi
edge=$(sed -n 's/^    image: //p' "$source_dir/remote.yaml")
cp "$source_dir"/{compose.yaml,operations.sh} "$source_dir"/vps/{Caddyfile,edge.yaml} "$test_root/"
cd "$test_root"
port=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export CODE60_HOST_PORT="$port" CODE60_SERVER_IP=127.0.0.1 CODE60_DOMAIN="code60.test:$port"
export CODE60_ORIGIN="https://$CODE60_DOMAIN" CODE60_EDGE_IMAGE="$edge" OPENROUTER_API_KEY=""
export CODE60_TLS_KEY="$PWD/Caddyfile" CODE60_TLS_CERT="$PWD/Caddyfile"
export CODE60_HASH CODE60_OPERATOR_PUBLIC_KEY CODE60_SERVER_IMAGE
CODE60_SERVER_IMAGE=$(docker image inspect "$image" --format '{{.Id}}')
CODE60_OPERATOR_PUBLIC_KEY=$(node -e 'const pair=require("node:crypto").generateKeyPairSync("ed25519");require("node:fs").writeFileSync("operator.pem",pair.privateKey.export({format:"pem",type:"pkcs8"}));console.log(pair.publicKey.export({format:"der",type:"spki"}).toString("base64"))')
password=$(openssl rand -hex 20)
CODE60_HASH=$(printf '%s\n' "$password" | docker run --rm -i --network none "$edge" caddy hash-password)
cat >private.yaml <<EOF
services:
  https:
    ports: !override
      - "127.0.0.1:$port:$port"
EOF
# Match the literal Caddy placeholder before environment expansion.
# shellcheck disable=SC2016
sed '/^{$CODE60_DOMAIN} {/a\
 tls internal
' Caddyfile >private && mv private Caddyfile
# shellcheck source=docker/server/operations.sh
source ./operations.sh
server_compose(){
  docker compose --env-file /dev/null -p "$project" -f compose.yaml -f edge.yaml -f private.yaml --profile server "$@"
}
server_access(){
  server_compose exec -T code60 code60-gateway "$@" <operator.pem
}
cleanup(){
  server_compose down --volumes || true
  for v in home projects control; do docker volume rm "$project-$v" || true; done
  if [[ -z ${CODE60_TEST_SERVER_IMAGE:-} ]]; then docker image rm "$image"; fi
  rm -rf "${test_root:?}"
}
trap cleanup EXIT
for v in home projects control; do docker volume create "$project-$v" >/dev/null; done
server_storage init first-install
server_compose up -d --wait --pull never
server_access ready >/dev/null
server_compose cp https:/data/caddy/pki/authorities/local/root.crt root.crt
probe(){
  curl --cacert root.crt --resolve "$CODE60_DOMAIN:127.0.0.1" --noproxy '*' --silent --show-error --output response --write-out '%{http_code}' "$@"
}
[[ $(probe "$CODE60_ORIGIN/api/connection") == 401 ]]
printf 'user = "owner:%s"\n' "$password" >login
[[ $(probe --config login "$CODE60_ORIGIN/api/connection") == 200 ]]
grep -q '"requirePairing":true' response
[[ $(probe --config login "$CODE60_ORIGIN/management/status") == 403 ]]
server_access pair >/dev/null
transfer_dir="$test_root/transfer"
mkdir "$transfer_dir"
openssl rand -hex 32 >recovery.key
server_drain check 120 >/dev/null
server_transfer backup daily-check <recovery.key >/dev/null
server_transfer verify daily-check <recovery.key >/dev/null
server_storage resume resume-check >/dev/null
server_compose up -d --wait --pull never
server_access ready >/dev/null
echo "VPS login, pairing, encrypted backup and restart passed."
