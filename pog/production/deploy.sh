#!/usr/bin/env bash
# Deploy the browser, session service and Rust HTTP API from protected main.
# The background scheduler has its own release and promotion process.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$GITHUB_REF" == refs/heads/main && ( "$GITHUB_EVENT_NAME" == push || "$GITHUB_EVENT_NAME" == workflow_dispatch ) ]] || exit 1
[[ "$FUNCTION_PREFIX" =~ ^[a-zA-Z0-9_-]+$ && "$AWS_REGION" =~ ^[a-z0-9-]+$ ]] || exit 1
[[ "${ECR_BASE%%.*}" =~ ^[0-9]{12}$ && "$ECR_BASE" == "${ECR_BASE%%.*}.dkr.ecr.$AWS_REGION.amazonaws.com/$FUNCTION_PREFIX" ]] || exit 1
[[ "$RELEASE" =~ ^pog-[0-9a-f]{40}-[0-9]+-[0-9]+$ ]] || exit 1
function_name="$FUNCTION_PREFIX-pog"
lambda_repo="$ECR_BASE-pog"
session_repo="$ECR_BASE-pog-session"
session_tag="$session_repo:pog-session-arm64"
public=https://app.infrawrench.com

push_session() {
  docker tag pog-session:build "$session_tag"
  docker push "$session_tag"
}

case "${1:-}" in
  publish)
    docker tag pog-lambda:build "$lambda_repo:$RELEASE"
    docker tag pog-session:build "$session_repo:$RELEASE"
    docker push "$lambda_repo:$RELEASE"
    docker push "$session_repo:$RELEASE"
    exit 0
    ;;
  seed)
    [[ "$GITHUB_EVENT_NAME" == workflow_dispatch ]] || exit 1
    # The seed option must never move a running session host.
    aws ecr describe-images --repository-name "$function_name-session" --filter tagStatus=TAGGED \
      --output json | jq -e '[.imageDetails[].imageTags[]?] | index("pog-session-arm64") == null' >/dev/null || {
        echo 'Check failed or the session tag is already seeded. Use a normal deployment.' >&2
        exit 1
      }
    push_session
    echo "Set pog_initial_image_tag = \"$RELEASE\" in the production Terraform configuration." | tee -a "$GITHUB_STEP_SUMMARY"
    exit 0
    ;;
  deploy) : "${CLOUDFLARE_API_TOKEN:?Cloudflare token is required}" ;;
  *) exit 2 ;;
esac

umask 077
scratch=$(mktemp -d)
trap 'rm -r "$scratch"' EXIT
url=$(aws lambda get-function-url-config --function-name "$function_name" --qualifier live --query FunctionUrl --output text)
url=${url%/}
[[ "$url" =~ ^https://[a-z0-9]+\.lambda-url\.[a-z0-9-]+\.on\.aws$ && "$url" == *".lambda-url.$AWS_REGION.on.aws" ]] || exit 1
# The shared edge secret also contains production's URL and app credentials.
# Select just the gateway key in memory and pair it with our own alias URL.
aws secretsmanager get-secret-value --secret-id "$FUNCTION_PREFIX/edge-env" \
  --query SecretString --output text | jq -e --arg url "$url" '
    .LAMBDA_GATEWAY_SECRET | select(type == "string" and length > 0 and (test("[\\r\\n]") | not)) |
    {LAMBDA_GATEWAY_SECRET: ., LAMBDA_GATEWAY_URL: $url}' >"$scratch/worker.json"
jq -r '"x-iw-gateway-secret: " + .LAMBDA_GATEWAY_SECRET' "$scratch/worker.json" >"$scratch/header"

prior=$(aws lambda get-alias --function-name "$function_name" --name live --output json)
version=$(aws lambda update-function-code --function-name "$function_name" \
  --image-uri "$lambda_repo:$RELEASE" --publish --query Version --output text)
[[ "$version" =~ ^[0-9]+$ ]] || exit 1
aws lambda wait published-version-active --function-name "$function_name" --qualifier "$version"
revision=$(aws lambda update-alias --function-name "$function_name" --name live \
  --function-version "$version" --revision-id "$(jq -r .RevisionId <<<"$prior")" --query RevisionId --output text)
# A healthy old alias or a request routed to Node is not a successful rollout.
check_lambda() {
  local endpoint="$1"
  shift
  curl -fsS --max-time 45 --dump-header "$scratch/lambda.headers" "$@" "$endpoint/api/health" |
    jq -e '.ok == true and (.plugins | type == "number" and . > 0)' >/dev/null &&
    tr -d '\r' <"$scratch/lambda.headers" | grep -Fixq "x-pog-lambda-version: $version"
}

ready=false
for _ in {1..4}; do
  if check_lambda "$url" -H "@$scratch/header"; then ready=true; break; fi
  sleep 2
done
if [[ "$ready" != true ]]; then
  echo "Native API health check failed. Restoring the previous Pog Lambda version." >&2
  aws lambda update-alias --function-name "$function_name" --name live \
    --function-version "$(jq -r .FunctionVersion <<<"$prior")" --revision-id "$revision" >/dev/null
  exit 1
fi

push_session
pnpm --filter @infrawrench/web exec wrangler deploy -c "$PWD/pog/production/wrangler.jsonc" \
  --secrets-file "$scratch/worker.json" --old-asset-ttl 86400

# The session agent checks ECR every minute. An old healthy server does
# not prove the new release is running. Check its baked-in release marker.
for _ in {1..36}; do
  if curl -fsS --max-time 10 -D - -o /dev/null "$public/healthz" | tr -d '\r' | grep -Fix "x-pog-release: $RELEASE" &&
      check_lambda "$public"; then
    curl -fsS --max-time 15 -o /dev/null "$public/"
    node pog/scripts/check-web-assets.mjs "$public"
    echo "Deployed $RELEASE (Pog Lambda version $version) at $public" | tee -a "$GITHUB_STEP_SUMMARY"
    exit 0
  fi
  sleep 10
done
echo "The public hostname did not report both session $RELEASE and Lambda $version" >&2
exit 1
