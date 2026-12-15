#!/usr/bin/env bash
# Run in a clean CI checkout. No finding text or reports are sent to Actions.
set -euo pipefail
base=${1:?Supply the base commit for the incoming history}
[[ "$base" =~ ^[0-9a-f]{40}$ ]] || exit 1
git rev-parse --verify "$base^{commit}" >/dev/null
root=$(git rev-parse --show-toplevel)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
version=8.30.1
case "$(uname -sm)" in
  'Linux x86_64') platform=linux_x64; digest=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
  'Darwin arm64') platform=darwin_arm64; digest=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
  *) echo "Unsupported scanner platform" >&2; exit 1 ;;
esac

archive_name="gitleaks_${version}_${platform}.tar.gz"
cache_dir="${BW_GITLEAKS_CACHE_DIR:-}"
use_cached=0

if [[ -n "$cache_dir" ]]; then
  cached_archive="$cache_dir/$archive_name"
  if [[ -f "$cached_archive" && ! -L "$cached_archive" ]]; then
    if echo "$digest  $cached_archive" | shasum -a 256 -c - >/dev/null 2>&1; then
      cp "$cached_archive" scanner.tgz
      use_cached=1
    else
      rm -f "$cached_archive"
    fi
  fi
fi

if [[ "$use_cached" -ne 1 ]]; then
  curl -fsSL --retry 3 "https://github.com/gitleaks/gitleaks/releases/download/v$version/$archive_name" -o scanner.tgz
fi

echo "$digest  scanner.tgz" | shasum -a 256 -c -

if [[ "$use_cached" -ne 1 && -n "$cache_dir" ]]; then
  mkdir -p "$cache_dir"
  tmp_cached="$cache_dir/.${archive_name}.$$.tmp"
  cp scanner.tgz "$tmp_cached"
  mv -f "$tmp_cached" "$cache_dir/$archive_name"
fi

tar -xzf scanner.tgz gitleaks
printf '[extend]\nuseDefault = true\n' > rules.toml
touch .gitleaksignore
scan() {
  if ! ./gitleaks "$@" --config "$scratch/rules.toml" --gitleaks-ignore-path "$scratch/.gitleaksignore" \
      --ignore-gitleaks-allow --redact --no-banner >/dev/null 2>&1; then
    echo "Secret scan failed ($1). Inspect locally with redaction. No report was uploaded." >&2
    exit 1
  fi
}
# Include credentials introduced and then deleted in an intermediate commit.
scan git "$root" --log-opts="$base..HEAD --full-history --diff-merges=first-parent"
# Scan the full tracked snapshot as well, including merge resolutions.
mkdir snapshot
git -C "$root" checkout-index --all --prefix="$scratch/snapshot/"
scan dir snapshot
