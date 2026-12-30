# Source after defining server_compose and server_access in the installation guide.
server_storage() {
  server_compose run --rm -T --no-deps storage "$@"
}

server_transfer() {
  server_compose run --rm -T --no-deps -v "${transfer_dir:?Set a private transfer directory}:/transfer" storage "$@"
}

# A timeout closes admission until an explicit cancel. Never stop a busy writer.
server_drain() (
  case "${2:-60}" in *[!0-9]*) echo '{"version":1,"error":"Use a timeout in seconds."}'; exit 1;; esac
  server_storage drain "${1:?Supply a request ID}" >/dev/null || exit 1
  deadline=$(( $(date +%s) + ${2:-60} ))
  while :; do
    if drain_result=$(server_access settled); then break; else code=$?; fi
    if [ "$code" != 3 ] || [ "$(date +%s)" -ge "$deadline" ]; then
      printf '%s\n' "$drain_result"
      exit "$code"
    fi
    sleep 1
  done
  id=$(server_compose ps -q code60) || exit 1
  server_compose stop || exit 1
  if [ "$(docker inspect --format '{{.State.Status}}/{{.State.ExitCode}}' "$id")" != exited/0 ]; then
    echo '{"version":1,"error":"Unclean stop. Reconcile outstanding work before proceeding."}'
    exit 1
  fi
  server_storage report
)
