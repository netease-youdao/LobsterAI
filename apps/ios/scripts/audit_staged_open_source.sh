#!/usr/bin/env bash
set -eu

cd "$(dirname "$0")/.."
prefix=$(git rev-parse --show-prefix)

tmp_root=$(mktemp -d "${TMPDIR:-/tmp}/lobsterai-staged-audit.XXXXXX")
trap 'rm -rf "$tmp_root"' EXIT HUP INT TERM
staged_paths="$tmp_root/staged-paths"
findings="$tmp_root/findings"

git diff --cached --relative --name-only --diff-filter=ACMR -z -- . > "$staged_paths"
if [ ! -s "$staged_paths" ]; then
  echo "Open-source staged audit passed (no staged files)."
  exit 0
fi

content_pattern='lobsterai-(ios|android)-internal|gitlab\.(corp|internal|intra)\.|lobsterai-server-test\.youdao\.com|https?://[^/]*(mvn|nexus)[^/]*(netease|youdao)|^[[:space:]]*import[[:space:]]+(NELoginEngine|YD[A-Za-z0-9_]+)|DEVELOPMENT_TEAM[[:space:]]*=[[:space:]]*[A-Z0-9]{10}|keychain-access-groups|accountShare|(wx|tencent)[A-Za-z0-9_-]*TODO|-----BEGIN ([A-Z ]+ )?PRIVATE KEY-----|AKIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}'
specs_pattern='lobsterai-server-test\.youdao\.com|有道登录态|NELoginEngine|YDMobLogin|(^|[^[:alnum:]_])NOS([^[:alnum:]_]|$)|REMOTE_[A-Z0-9_]+|docs/(api|specs)/|(^|[^[:alnum:]_])V(8[0-9]|9[0-9])([^[:alnum:]_]|$)'

while IFS= read -r -d '' staged_path; do
  case "$staged_path" in
    .gitmodules|Config/Local.xcconfig|Config/Local-Info.plist|developing_pods/NELoginEngine|developing_pods/NELoginEngine/*|vendor/NELoginEngine|vendor/NELoginEngine/*|LobsterAI/plugin.plist|LobsterAI/LobsterAI.entitlements|LobsterAI/Login/NativeLoginService.swift|LobsterAI/Login/NativeLoginSessionStore.swift|LobsterAI/Login/NativeLoginAccountProtocol.swift|LobsterAI/Login/NativeLoginViewController.swift|LobsterAITests/NativeLoginSessionStoreTests.swift|LobsterAITests/NativeLoginViewControllerTests.swift|Pods/*|*/private-auth|*/private-auth/*|*/private_auth|*/private_auth/*|*/internal-auth|*/internal-auth/*|*/internal_auth|*/internal_auth/*|*/internal-sdk|*/internal-sdk/*|*/internal_sdk|*/internal_sdk/*|*.framework|*.framework/*|*.xcframework|*.xcframework/*|*.a|*.dylib)
      echo "$staged_path: internal-only path" >> "$findings"
      continue
      ;;
    scripts/audit_open_source.sh|scripts/audit_staged_open_source.sh)
      continue
      ;;
  esac

  if printf '%s\n' "$staged_path" | grep -Eiq '(^|/)(\.env($|\.)|.*\.(pem|p8|p12|pfx|mobileprovision)$|.*private.*key|credentials?\.(json|ya?ml|plist|txt)|secrets?\.(json|ya?ml|plist|txt))$'; then
    echo "$staged_path: sensitive-looking file name" >> "$findings"
    continue
  fi

  if git show ":${prefix}$staged_path" | grep -IEq "$content_pattern"; then
    echo "$staged_path: sensitive or internal-only content" >> "$findings"
  fi

  case "$staged_path" in
    specs/*.md|specs/*/*.md|specs/*/*/*.md|specs/*/*/*/*.md)
      if git show ":${prefix}$staged_path" | grep -IEq "$specs_pattern"; then
        echo "$staged_path: internal environment or implementation details" >> "$findings"
      fi
      ;;
  esac

  if [ "$staged_path" = "Podfile.lock" ] &&
     git show ":${prefix}$staged_path" | grep -Eq '(^|[[:space:]/])(LobsterInternalAuth|LobsterNativeLogin|NELoginEngine|YDAccountSDK|YDCommon|YDMobLogin|YDPlugin)([[:space:]/(:]|$)'; then
    echo "$staged_path: internal dependency" >> "$findings"
  fi

  if [ "$staged_path" = "LobsterAI.xcodeproj/project.pbxproj" ] &&
     git show ":${prefix}$staged_path" | grep -Fq 'Pods-LobsterAI-frameworks.sh'; then
    echo "$staged_path: internal CocoaPods embed phase" >> "$findings"
  fi
done < "$staged_paths"

if [ -s "$findings" ]; then
  echo "Commit blocked by open-source staged audit:" >&2
  cat "$findings" >&2
  echo >&2
  echo "Unstage the listed files, or switch once to the public dependency state before committing dependency/project changes." >&2
  exit 1
fi

echo "Open-source staged audit passed."
