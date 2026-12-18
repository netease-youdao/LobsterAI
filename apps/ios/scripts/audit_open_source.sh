#!/usr/bin/env bash
set -euo pipefail

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repo_root"

tmp_root=$(mktemp -d "${TMPDIR:-/tmp}/lobsterai-open-source-audit.XXXXXX")
trap 'rm -rf "$tmp_root"' EXIT HUP INT TERM
publishable_files="$tmp_root/publishable-files"
publishable_paths_nul="$tmp_root/publishable-paths-nul"
publishable_paths="$tmp_root/publishable-paths"

git ls-files --cached --others --exclude-standard -z |
  while IFS= read -r -d '' path; do
    if [ -e "$path" ] || [ -L "$path" ]; then
      printf '%s\0' "$path" >> "$publishable_paths_nul"
      [ -f "$path" ] && printf '%s\0' "$path" >> "$publishable_files"
    fi
  done
tr '\0' '\n' < "$publishable_paths_nul" > "$publishable_paths"

required_files="LICENSE README.md README_zh.md .gitignore .githooks/pre-commit Gemfile Podfile Config/Shared.xcconfig Config/App-Debug.xcconfig Config/App-Release.xcconfig scripts/audit_open_source.sh scripts/audit_staged_open_source.sh"
for path in $required_files; do
  if [ ! -f "$path" ]; then
    echo "Missing required open-source file: $path" >&2
    exit 1
  fi
done

if grep -Ei '^(Config/Local\.xcconfig|Config/Local-Info\.plist|\.gitmodules|developing_pods/NELoginEngine(/|$)|vendor/NELoginEngine(/|$)|LobsterAI/plugin\.plist|LobsterAI/LobsterAI\.entitlements|LobsterAI/Login/NativeLogin(Service|SessionStore|AccountProtocol|ViewController)\.swift|LobsterAITests/NativeLogin(SessionStore|ViewController)Tests\.swift)$|(^|/)(private[-_]?auth|internal[-_]?(auth|sdk))(/|$)|\.(framework|xcframework)(/|$)|\.(a|dylib)$' "$publishable_paths" > "$tmp_root/internal-path-findings"; then
  echo "Internal-only paths are present in the publishable file set:" >&2
  cat "$tmp_root/internal-path-findings" >&2
  exit 1
fi

xargs -0 grep -IlE 'lobsterai-(ios|android)-internal|gitlab\.(corp|internal|intra)\.|lobsterai-server-test\.youdao\.com|https?://[^/]*(mvn|nexus)[^/]*(netease|youdao)|^[[:space:]]*import[[:space:]]+(NELoginEngine|YD[A-Za-z0-9_]+)|DEVELOPMENT_TEAM[[:space:]]*=[[:space:]]*[A-Z0-9]{10}|keychain-access-groups|accountShare|(wx|tencent)[A-Za-z0-9_-]*TODO|-----BEGIN ([A-Z ]+ )?PRIVATE KEY-----|AKIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}' < "$publishable_files" > "$tmp_root/content-findings-raw" || true
grep -Ev '^scripts/audit_(open_source|staged_open_source)\.sh$' "$tmp_root/content-findings-raw" > "$tmp_root/content-findings" || true
if [ -s "$tmp_root/content-findings" ]; then
  echo "Sensitive or internal-only content found:" >&2
  cat "$tmp_root/content-findings" >&2
  exit 1
fi

if [ -f "Podfile.lock" ] &&
   grep -Eq '(^|[[:space:]/])(LobsterInternalAuth|LobsterNativeLogin|NELoginEngine|YDAccountSDK|YDCommon|YDMobLogin|YDPlugin)([[:space:]/(:]|$)' "Podfile.lock"; then
  echo "Internal dependency found in Podfile.lock." >&2
  echo "Run LOBSTER_BUILD=public bundle exec pod install before publishing." >&2
  exit 1
fi

specs_pattern='lobsterai-server-test\.youdao\.com|有道登录态|NELoginEngine|YDMobLogin|(^|[^[:alnum:]_])NOS([^[:alnum:]_]|$)|REMOTE_[A-Z0-9_]+|docs/(api|specs)/|(^|[^[:alnum:]_])V(8[0-9]|9[0-9])([^[:alnum:]_]|$)'
: > "$tmp_root/internal-spec-findings"
while IFS= read -r path; do
  case "$path" in
    specs/*.md|specs/*/*.md|specs/*/*/*.md|specs/*/*/*/*.md)
      if grep -IEq "$specs_pattern" "$path"; then
        echo "$path" >> "$tmp_root/internal-spec-findings"
      fi
      ;;
  esac
done < "$publishable_paths"
if [ -s "$tmp_root/internal-spec-findings" ]; then
  echo "Internal environment or implementation details found in public specs:" >&2
  cat "$tmp_root/internal-spec-findings" >&2
  exit 1
fi

if [ -f "LobsterAI.xcodeproj/project.pbxproj" ] &&
   grep -Fq 'Pods-LobsterAI-frameworks.sh' "LobsterAI.xcodeproj/project.pbxproj"; then
  echo "Internal CocoaPods embed phase found in LobsterAI.xcodeproj/project.pbxproj." >&2
  echo "Run LOBSTER_BUILD=public bundle exec pod install before publishing." >&2
  exit 1
fi

if grep -Ei '(^|/)(\.env($|\.)|.*\.(pem|p8|p12|pfx|mobileprovision)$|.*private.*key|credentials?\.(json|ya?ml|plist|txt)|secrets?\.(json|ya?ml|plist|txt))$' "$publishable_paths" > "$tmp_root/name-findings"; then
  echo "Sensitive-looking file names found:" >&2
  cat "$tmp_root/name-findings" >&2
  exit 1
fi

echo "Open-source audit passed."
