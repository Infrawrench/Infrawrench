#!/usr/bin/env bash
# Only ever point these processes at the local, disposable CI database.
set -euo pipefail
cd "$(dirname "$0")/../.."
port=${PG_SMOKE_PORT:-5432}
[[ "$port" =~ ^[0-9]+$ ]] || exit 1
export DATABASE_URL="postgresql://pog_smoke:pog_smoke@127.0.0.1:$port/pog_smoke?sslmode=disable"
export ENCRYPTION_MASTER_KEY='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
export WORKOS_COOKIE_PASSWORD='local-only-0123456789abcdef0123456789abcdef'
export WORKOS_API_KEY=sk_test WORKOS_CLIENT_ID=client_test
export LAMBDA_GATEWAY_SECRET=test-gateway
# An accidental use of the shared role settings would now bootstrap the
# database, start polling or fail the HTTP checks below.
export INFRAWRENCH_POLLER=only INFRAWRENCH_AUTO_BOOTSTRAP=true
export POD_IP=127.0.0.1 INTERNAL_RELAY_SECRET=smoke
unset INFRAWRENCH_APP_ENV_SECRET_ARN AWS_LAMBDA_FUNCTION_NAME
log=$(mktemp)
cleanup() {
  if [[ -n "${pid:-}" ]]; then
    kill "$pid" 2>/dev/null || true
    for _ in {1..8}; do
      if ! kill -0 "$pid" 2>/dev/null; then break; fi
      sleep 1
    done
    kill -KILL "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  if [[ -n "${cid:-}" ]]; then
    docker logs "$cid" >"$log" 2>&1 || true
    docker rm -f "$cid" >/dev/null || true
  fi
  tail -20 "$log"
  rm -f "$log"
}
trap cleanup EXIT
case "$1" in
  session)
    node pog/dist/server/server.mjs >"$log" 2>&1 &
    pid=$!
    base=http://127.0.0.1:3000
    auth=(-H "Accept: application/json")
    ;;
  lambda)
    cid=$(docker run --detach --network host --read-only --tmpfs /tmp \
      -e AWS_LAMBDA_FUNCTION_VERSION=7 -e DATABASE_URL -e ENCRYPTION_MASTER_KEY -e WORKOS_COOKIE_PASSWORD \
      -e WORKOS_API_KEY -e WORKOS_CLIENT_ID -e LAMBDA_GATEWAY_SECRET \
      -e INFRAWRENCH_POLLER -e INFRAWRENCH_AUTO_BOOTSTRAP -e POD_IP -e INTERNAL_RELAY_SECRET \
      "${2:?pass the local Lambda image}")
    base=http://127.0.0.1:8080
    auth=(-H "x-iw-gateway-secret: $LAMBDA_GATEWAY_SECRET")
    ;;
  *) exit 2 ;;
esac
for _ in {1..60}; do
  if curl -fs --max-time 2 "${auth[@]}" "$base/healthz" >/dev/null; then break; fi
  if [[ -n "${pid:-}" ]]; then kill -0 "$pid"; else [[ "$(docker inspect -f '{{.State.Running}}' "$cid")" = true ]] || exit 1; fi
  sleep 1
done
curl -fsS --max-time 15 "${auth[@]}" "$base/api/health" | jq -e '.ok == true and (.plugins | type == "number" and . > 0)'
# A redirect alone can also lead to the provider's error page. Check the
# authorization request from both targets without sending it to WorkOS.
curl -fsS --max-time 10 "${auth[@]}" -o /dev/null -w '%{redirect_url}' "$base/api/auth/sign-in" |
  node -e '
    const assert = require("node:assert/strict");
    const url = new URL(require("node:fs").readFileSync(0, "utf8"));
    assert.equal(url.pathname, "/user_management/authorize");
    assert.equal(url.searchParams.get("response_type"), "code");
    assert.equal(url.searchParams.get("provider"), "authkit");
    assert.equal(url.searchParams.get("client_id"), "client_test");
    assert.equal(url.searchParams.get("redirect_uri"), "https://pog.infrawrench.com/callback");
    assert.ok(url.searchParams.get("state"));
  '
if [[ "$1" == session ]]; then
  curl -fsS --max-time 5 -D - -o /dev/null "$base/healthz" | tr -d '\r' | grep -Fix "x-pog-release: $(cat pog/dist/server/release)"
  # This also checks that the QuickJS module shipped alongside the runner.
  node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
const child = spawn(process.execPath, ["pog/dist/server/workflow-runner.mjs"], {
  env: {},
  stdio: ["pipe", "pipe", "inherit"],
  timeout: 15000,
});
const source = 'graph.render({chart:{type:"stat",value:42}})';
child.stdin.write(JSON.stringify({ do: "graph", source }) + "\n");
let reply = "";
for await (const chunk of child.stdout) reply += chunk;
assert.equal(JSON.parse(reply).done?.spec?.chart?.value, 42, reply);
NODE
else
  [[ "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$base/api/health")" = 403 ]] || exit 1
  curl -fsS --max-time 5 -D - -o /dev/null "${auth[@]}" "$base/api/health" | tr -d '\r' | grep -Fix 'x-pog-lambda-version: 7'
  check_handoff() {
    local reason="$1" headers
    shift
    headers=$(curl -sS --max-time 5 -D - -o /dev/null "${auth[@]}" "$@" | tr -d '\r')
    grep -Eq '^HTTP/[^ ]+ 421( |$)' <<<"$headers"
    grep -Fix "x-iw-session-handoff: $reason" <<<"$headers"
  }
  check_handoff route "$base/api/ws"
  check_handoff route -d '{"trigger":"manual"}' "$base/api/org/example/custom-graphs/g1/render"
  # This database has no accounts table. An uncertain lookup must hand off
  # before the native API attempts to process a write.
  check_handoff "bastion-bound account" -d '{}' "$base/api/org/example/accounts/unknown/sync"
fi
[[ "$(psql "$DATABASE_URL" -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")" = 0 ]] || exit 1
