#!/usr/bin/env bash
set -euo pipefail

container=$(docker run --rm -d -p 127.0.0.1::3001 \
  --tmpfs /app/data:uid=1000,gid=1000 -e HOST_PASSCODE=ci-only "${1:?Supply the image to test}")
trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT

base_url="http://$(docker port "$container" 3001/tcp)"
for ((attempt=0; attempt<30; attempt++)); do
  if curl --silent --fail --max-time 2 "$base_url/api/health" >/dev/null; then
    page=$(curl --silent --fail --max-time 3 "$base_url/buzz/DEMO")
    grep -q '<div id="root"' <<< "$page"
    handshake=$(curl --silent --fail --max-time 3 "$base_url/socket.io/?EIO=4&transport=polling")
    grep -q '^0{"sid":' <<< "$handshake"
    test "$(curl --silent --max-time 3 --output /dev/null --write-out '%{http_code}' "$base_url/api/host-auth")" = 401
    exit 0
  fi
  sleep 1
done
docker logs "$container" >&2
exit 1
