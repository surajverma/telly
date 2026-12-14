#!/usr/bin/env bash
# Builds the Telly image and checks it against the mock JioTV Go API:
# UI files, pass-through to JioTV Go, playlist links behind a proxy, and that
# it runs as a non-root user. CI runs this before publishing the image.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT=8090
MOCK_PORT=5099
IMAGE=telly:test
failures=0

check() { # name, command...
	local name="$1"
	shift
	if "$@"; then echo "  ✓ $name"; else echo "  ✗ $name"; failures=$((failures + 1)); fi
}

cleanup() {
	docker rm -f telly-test >/dev/null 2>&1 || true
	[ -n "${mock_pid:-}" ] && kill "$mock_pid" 2>/dev/null || true
}
trap cleanup EXIT

docker build -q --build-arg TELLY_BUILD="test-build" -t "$IMAGE" "$ROOT" >/dev/null
echo "Image size: $(docker image inspect "$IMAGE" --format '{{.Size}}' | awk '{ printf "%.1f MB", $1 / 1e6 }')"

MOCK_ONLY=1 PORT=$MOCK_PORT node "$ROOT/dev/serve.mjs" >/dev/null 2>&1 &
mock_pid=$!

docker run -d --name telly-test --network host \
	-e JIOTV_UPSTREAM="127.0.0.1:$MOCK_PORT" -e PORT=$PORT "$IMAGE" >/dev/null

B="http://127.0.0.1:$PORT"
for _ in $(seq 1 50); do
	curl -fs -o /dev/null "$B/" && break
	sleep 0.2
done
docker logs telly-test 2>&1 | sed 's/^/  log: /'

echo "Container"
check "serves the UI" sh -c "curl -fs '$B/' | grep -q '<title>Telly</title>'"
check "serves app files" curl -fs -o /dev/null "$B/app/js/main.js"
check "serves the service worker" sh -c "curl -fsI '$B/sw.js' | grep -qi 'content-type: application/javascript'"
check "build stamp is applied" sh -c "curl -fs '$B/app/js/version.js' | grep -q 'BUILD = \"test-build\"'"
check "manifest has the right type" sh -c "curl -fsI '$B/app/manifest.webmanifest' | grep -qi 'content-type: application/manifest+json'"
check "passes /channels to JioTV Go" sh -c "curl -fs '$B/channels' | grep -q '\"code\":200'"
check "passes /classic to JioTV Go's index" sh -c "curl -fs '$B/classic' | grep -q 'already logged in'"
check "stream redirect passes through" sh -c "curl -s -o /dev/null -w '%{http_code}' '$B/live/101' | grep -q 302"
check "playlist keeps https from a trusted proxy" sh -c "curl -fsL -H 'X-Forwarded-Proto: https' -H 'Host: tv.example.com' '$B/playlist.m3u' | grep -q '^https://tv.example.com/live/'"
check "playlist uses http without a proxy" sh -c "curl -fsL -H 'Host: tv.example.com' '$B/playlist.m3u' | grep -q '^http://tv.example.com/live/'"
check "runs as a non-root user" sh -c "[ \"\$(docker exec telly-test id -u)\" != 0 ]"
check "fails clearly without JIOTV_UPSTREAM" sh -c "docker run --rm '$IMAGE' 2>&1 | grep -q 'JIOTV_UPSTREAM is not set'"

if [ "$failures" -gt 0 ]; then
	echo "$failures container check(s) failed"
	exit 1
fi
echo "All container checks passed"
