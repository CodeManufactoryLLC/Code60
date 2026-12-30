#!/bin/bash
# SSM runs this as root. Never trace commands or output credentials.
set -euo pipefail
umask 077
step=configuration
trap 'echo "Code60 bootstrap failed during $step. Inspect the association and the recovery guide." >&2' ERR
image=$1 volume=$2 host=$3 name=$4 target=$5 region=$6 restore=$7 stack=$8
# On first installation, CloudFormation must see our result even if SSM reports
# an empty association as successful. Later updates reuse the completed gate.
login_dir=
report_install() {
  local status=$1 state
  if [[ -n $login_dir ]]; then
    rm -f "$login_dir/config.json"
    rmdir "$login_dir"
  fi
  state=$(aws cloudformation describe-stack-resource --region "$region" --stack-name "$stack" \
    --logical-resource-id ServerReady --query StackResourceDetail.ResourceStatus --output text)
  if [[ $state == CREATE_IN_PROGRESS ]]; then
    aws cloudformation signal-resource --region "$region" --stack-name "$stack" \
      --logical-resource-id ServerReady --unique-id "$volume" --status "$status"
  fi
}
trap 'report_install FAILURE' EXIT
root=/srv/code60
exec 9>/run/code60-bootstrap.lock
flock -n 9
step=packages
dnf install -y docker nginx openssl iptables-nft >/dev/null
systemctl enable --now docker
step=storage
install -d -m 700 /etc/code60 "$root"
device=/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_${volume/-/}
for _ in {1..60}; do [[ -b "$device" ]] && break; sleep 2; done
[[ -b "$device" ]]
if ! mountpoint -q "$root"; then
  # A failed probe must never look like an empty volume. On Amazon Linux
  # wipefs -o means offset, unlike the output option on blkid.
  signatures=$(wipefs --no-act --output TYPE --noheadings "$device")
  if [[ -z "$signatures" ]]; then
    if [[ "$restore" != fresh || -e /etc/code60/settings ]]; then
      echo "Refusing to format an empty recovery or previously configured disk." >&2
      exit 1
    fi
    mkfs.ext4 -q "$device"
  elif [[ "$signatures" != ext4 ]]; then
    echo "Unknown or conflicting disk signatures. Check the volume before retrying." >&2
    exit 1
  fi
  filesystem=$(blkid -p -s TYPE -o value "$device")
  if [[ "$filesystem" != ext4 ]]; then echo "Expected an ext4 data disk." >&2; exit 1; fi
  entry="$device $root ext4 defaults,nofail,nodev,nosuid 0 2"
  grep -Fqx "$entry" /etc/fstab || echo "$entry" >> /etc/fstab
  systemctl daemon-reload
  mount "$root"
fi
[[ "$(findmnt -nro SOURCE "$root")" == "$(readlink -f "$device")" ]]
chmod 700 "$root"
step=image
if [[ "$image" == *.dkr.ecr.us-east-1.amazonaws.com/* ]]; then
  DOCKER_CONFIG=$(mktemp -d)
  export DOCKER_CONFIG
  login_dir=$DOCKER_CONFIG
  aws ecr get-login-password --region "$region" | docker login --username AWS --password-stdin "${image%%/*}" >/dev/null
fi
docker pull --platform linux/amd64 "$image" >/dev/null
cd /etc/code60
printf 'image=%q\nvolume=%q\nhost=%q\nname=%q\n' "$image" "$volume" "$host" "$name" > next
if systemctl is-active --quiet code60 && ! cmp -s next settings; then
  step=drain-before-update
  echo "Drain and stop Code60 before changing releases." >&2
  exit 2
fi
mv next settings
# CODE60_FILES
chmod 700 /usr/local/sbin/code60-server
ctl=/usr/local/sbin/code60-server
step=installation
if [[ ! -f "$root/installed" ]]; then
  [[ "$restore" == fresh && ! -e "$root/control/installation.json" ]]
  install -d -o 1000 -g 1000 -m 700 "$root"/{home,projects,control,transfer} "$root/home/.local" "$root/home/.local/bin"
  if [[ ! -e "$root/operator.pem" ]]; then
    openssl genpkey -algorithm ED25519 -out "$root/operator.pem"
  fi
  "$ctl" init install-1 >/dev/null
  echo "$volume" > "$root/installed"
fi
[[ -s "$root/operator.pem" && -s "$root/control/installation.json" ]]
if ! systemctl is-active --quiet code60; then
  if [[ "$(<"$root/installed")" != "$volume" ]]; then
    [[ "$restore" == snapshot ]]
    # Hold automatic work before starting any process on a recovered volume.
    "$ctl" validate >/dev/null
    "$ctl" hold "snapshot-$volume" >/dev/null
    echo "$volume" > "$root/installed"
  fi
  "$ctl" validate >/dev/null
fi
step=private-tls
if [[ ! -s proxy.key || ! -s proxy.pem ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=$host" \
    -keyout proxy.key -out proxy.pem 2>/dev/null
fi
install -d -m 755 /var/lib/code60-health
install -m 644 /dev/null /var/lib/code60-health/ok
nginx -t
systemctl daemon-reload
systemctl enable nginx code60
systemctl restart nginx
systemctl start code60
step=gateway
for _ in {1..90}; do if "$ctl" health >/dev/null 2>&1; then break; fi; sleep 2; done
"$ctl" health >/dev/null
mode=$(python3 -c 'import json; print(json.load(open("/srv/code60/control/installation.json"))["mode"])')
if [[ "$mode" == active ]]; then
  "$ctl" ready >/dev/null
else
  [[ "$mode" == draining ]]
  "$ctl" settled >/dev/null
  if [[ "$restore" == snapshot && ! -e "$root/revoked-$volume" ]]; then
    "$ctl" revoke --all >/dev/null
    touch "$root/revoked-$volume"
  fi
fi
step=load-balancer
aws elbv2 wait target-in-service --region "$region" --target-group-arn "$target"
step=authenticated-origin
for _ in {1..60}; do
  redirect=$(curl --silent --max-time 8 --output /dev/null --write-out '%{http_code} %{redirect_url}' "https://$host/" || true)
  if [[ "$redirect" == "302 https://"*".auth.$region.amazoncognito.com/oauth2/authorize?"* ]]; then
    trap - EXIT
    report_install SUCCESS
    echo "Code60 verified ($mode)."
    exit 0
  fi
  sleep 5
done
echo "No Cognito challenge. Check DNS delegation and the HTTPS listener." >&2
exit 1
