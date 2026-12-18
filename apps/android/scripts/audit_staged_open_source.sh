#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."

prefix=$(git rev-parse --show-prefix)
failed=0
docs_pattern='https?://[^[:space:]]*-(test|staging|dev)\.|[[:alnum:]_.-]*(server|backend)[[:alnum:]_.-]*/docs/(api|specs)/|(^|[^[:alnum:]_])V[0-9]{2,}([^[:alnum:]_]|$)|私有(对象)?存储'
git diff --cached --relative --name-only --diff-filter=ACMR -z -- . | while IFS= read -r -d '' path; do
  case "$path" in
    */src/main/assets/*/*.dat|*/src/main/assets/*private*|*/src/main/java/*/auth/internal/*|*/libs/*.aar|*/libs/*.jar|*/src/main/jniLibs/*.so|private-auth/*|.local/*|local.properties|*.keystore|*.jks|*.pem|*.p12|*.pfx|*.key|*.p8)
      echo "Internal-only staged file: $path" >&2
      exit 1 ;;
    scripts/audit_open_source.sh|scripts/audit_staged_open_source.sh) continue ;;
  esac
  if git show ":${prefix}$path" | grep -IEq 'com\.(netease|youdao)\.[A-Za-z0-9_.-]+:|([A-Za-z0-9-]+\.)*(corp|intranet)\.[A-Za-z0-9.-]+|https?://[^/]*(mvn|nexus)[^/]*(netease|youdao)|-----BEGIN ([A-Z ]+ )?PRIVATE KEY-----|glpat-[A-Za-z0-9_-]{20,}'; then
    echo "Private dependency or credential staged in: $path" >&2
    exit 1
  fi
  if git show ":${prefix}$path" | grep -IE '^[[:space:]]*import com\.(netease|youdao)\.' |
      grep -Ev '^[[:space:]]*import com\.youdao\.lobsterai(\.|$)' >/dev/null; then
    echo "Non-public SDK import staged in: $path" >&2
    exit 1
  fi
  case "$path" in
    *.md)
      if git show ":${prefix}$path" | grep -IEq "$docs_pattern"; then
        echo "Non-public implementation detail staged in documentation: $path" >&2
        exit 1
      fi ;;
  esac
done || failed=1
[ "$failed" -eq 0 ] || exit 1
echo 'Staged open-source audit passed.'
