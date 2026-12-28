case "$(uname -m)" in
  x86_64) arch=amd64; sha256="$IW_TF_SHA256_AMD64" ;;
  aarch64 | arm64) arch=arm64; sha256="$IW_TF_SHA256_ARM64" ;;
  *) echo "There is no $IW_TF_PRODUCT build for $(uname -m)." >&2; exit 1 ;;
esac
if [ -z "$sha256" ]; then
  echo "$IW_TF_PRODUCT $IW_TF_VERSION has no pinned checksum for $arch." >&2
  exit 1
fi
if [ "$IW_TF_PRODUCT" = opentofu ]; then
  tf=tofu
  url="https://github.com/opentofu/opentofu/releases/download/v$IW_TF_VERSION/tofu_${IW_TF_VERSION}_linux_$arch.zip"
else
  tf=terraform
  url="https://releases.hashicorp.com/terraform/$IW_TF_VERSION/terraform_${IW_TF_VERSION}_linux_$arch.zip"
fi
zip="$IW_TF_CACHE/$IW_TF_PRODUCT-$IW_TF_VERSION-$arch.zip"
if ! echo "$sha256  $zip" | sha256sum --check --status 2>/dev/null; then
  rm -rf "$zip"
  mkdir -p "$IW_TF_CACHE"
  curl --fail --silent --show-error --location --retry 3 --output "$zip" "$url"
  echo "$sha256  $zip" | sha256sum --check --status || {
    echo "The download of $url does not match its pinned SHA-256." >&2
    exit 1
  }
fi
out="$(mktemp -d)"
mkdir "$out/bin"
unzip -q -o "$zip" "$tf" -d "$out/bin"
export PATH="$out/bin:$PATH"

printf 'terraform {\n  backend "http" {}\n}\n' > infrawrench_backend_override.tf
"$tf" init -input=false -no-color

"$tf" plan -input=false -no-color -lock-timeout="$IW_TF_LOCK_TIMEOUT" -out="$out/tfplan"
"$tf" show -json "$out/tfplan" > "$out/plan.json"
curl --fail-with-body --silent --show-error --retry 3 \
  --user "$TF_HTTP_USERNAME:$TF_HTTP_PASSWORD" \
  --header "content-type: application/json" \
  --data-binary "@$out/plan.json" \
  "$IW_TF_PLAN_URL"
