#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."

for required in gradlew gradle/wrapper/gradle-wrapper.jar gradle/wrapper/gradle-wrapper.properties auth-api/build.gradle auth-public/build.gradle scripts/audit_staged_open_source.sh; do
  [ -f "$required" ] || { echo "Missing public file: $required" >&2; exit 1; }
done

failed=0
docs_pattern='https?://[^[:space:]]*-(test|staging|dev)\.|[[:alnum:]_.-]*(server|backend)[[:alnum:]_.-]*/docs/(api|specs)/|(^|[^[:alnum:]_])V[0-9]{2,}([^[:alnum:]_]|$)|私有(对象)?存储'
git ls-files --cached --others --exclude-standard -z | while IFS= read -r -d '' path; do
  [ -f "$path" ] || continue
  case "$path" in
    */src/main/assets/*/*.dat|*/src/main/assets/*private*|*/src/main/java/*/auth/internal/*|*/libs/*.aar|*/libs/*.jar|*/src/main/jniLibs/*.so|private-auth/*|.local/*|local.properties|*.keystore|*.jks|*.pem|*.p12|*.pfx|*.key|*.p8)
      echo "Internal-only file: $path" >&2
      exit 1 ;;
    scripts/audit_open_source.sh|scripts/audit_staged_open_source.sh) continue ;;
  esac
  if grep -IlEq 'com\.(netease|youdao)\.[A-Za-z0-9_.-]+:|([A-Za-z0-9-]+\.)*(corp|intranet)\.[A-Za-z0-9.-]+|https?://[^/]*(mvn|nexus)[^/]*(netease|youdao)|-----BEGIN ([A-Z ]+ )?PRIVATE KEY-----|glpat-[A-Za-z0-9_-]{20,}' "$path"; then
    echo "Private dependency or credential in: $path" >&2
    exit 1
  fi
  if grep -IhE '^[[:space:]]*import com\.(netease|youdao)\.' "$path" |
      grep -Ev '^[[:space:]]*import com\.youdao\.lobsterai(\.|$)' >/dev/null; then
    echo "Non-public SDK import in: $path" >&2
    exit 1
  fi
  case "$path" in
    *.md)
      if grep -IEq "$docs_pattern" "$path"; then
        echo "Non-public implementation detail in documentation: $path" >&2
        exit 1
      fi ;;
  esac
done || failed=1
[ "$failed" -eq 0 ] || exit 1
echo 'Open-source file audit passed.'
