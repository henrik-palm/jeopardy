#!/usr/bin/env bash
set -euo pipefail

image=${1:?Supply the image to test}
archive=$(mktemp)
source=
restored=
container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null || true; fi
  if [[ -n "$restored" ]]; then docker volume rm "$restored" >/dev/null || true; fi
  if [[ -n "$source" ]]; then docker volume rm "$source" >/dev/null || true; fi
  rm -f "$archive"
}
trap cleanup EXIT
source=$(docker volume create)
restored=$(docker volume create)

docker run --rm --user root -v "$source:/app/data" \
  -e 'RESTORE_OWNER=["https://issuer.example","player-one"]' --entrypoint sh "$image" -ec '
  cd /app/data
  mkdir -p boards media media-owners
  encoded_owner=$(node -p "JSON.stringify(process.env.RESTORE_OWNER)")
  printf "{\"ownerId\":%s,\"complete\":true}\n" "$encoded_owner" > legacy-ownership.json
  printf "{\"id\":\"restore-fixture\",\"name\":\"Restore fixture\",\"rounds\":[],\"ownerId\":%s}\n" "$encoded_owner" > boards/restore-fixture.json
  printf "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" | base64 -d > media/clue.gif
  printf "{\"ownerId\":%s}\n" "$encoded_owner" > media-owners/clue.gif.json
  tar -czf - -C /app/data .
' > "$archive"

docker run --rm -i --user root -v "$restored:/app/data" --entrypoint sh "$image" -ec '
  tar -xzf - -C /app/data
  chown -R node:node /app/data
  test -s /app/data/legacy-ownership.json
  test -s /app/data/media-owners/clue.gif.json
' < "$archive"

container=$(docker run --rm -d -p 127.0.0.1::3001 -v "$restored:/app/data" \
  -e PROXY_AUTH_TOKEN=restore-test-only -e SSO_ISSUER=https://issuer.example "$image")
base_url="http://$(docker port "$container" 3001/tcp)"
for ((attempt=0; attempt<30; attempt++)); do
  if curl --silent --fail --max-time 2 "$base_url/api/health" >/dev/null; then
    auth=(-H 'X-Jeopardy-Admin: restore-test-only' -H 'X-Auth-Request-User: player-one')
    curl --silent --fail --max-time 3 "${auth[@]}" "$base_url/api/boards/restore-fixture" | grep -q 'Restore fixture'
    test "$(curl --silent --fail --max-time 3 "${auth[@]}" "$base_url/media/clue.gif" | base64 | tr -d '\n')" = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
    other=(-H 'X-Jeopardy-Admin: restore-test-only' -H 'X-Auth-Request-User: player-two')
    test "$(curl --silent --max-time 3 "${other[@]}" -o /dev/null -w '%{http_code}' "$base_url/api/boards/restore-fixture")" = 404
    exit 0
  fi
  sleep 1
done
docker logs "$container" >&2
exit 1
