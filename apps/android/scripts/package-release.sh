#!/usr/bin/env bash
set -euo pipefail

# Add new distribution channels here. Names also become the analytics channel.
SUPPORTED_CHANNELS=(official xiaomi huawei oppo vivo honor yingyongbao lenovo)

usage() {
  echo "Usage: $0 --channel=<name> [--clean]"
  echo "Channels: ${SUPPORTED_CHANNELS[*]}"
  echo "Versions come from app/build.gradle; they are not incremented automatically."
}

channel=''
clean=false
for arg in "$@"; do
  case "$arg" in
    --channel=*)
      if [[ -n "$channel" || -z "${arg#*=}" ]]; then
        echo 'Provide --channel exactly once with a non-empty value.' >&2
        exit 2
      fi
      channel="${arg#*=}"
      ;;
    --clean) clean=true ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown argument: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

supported=false
for candidate in "${SUPPORTED_CHANNELS[@]}"; do
  if [[ "$channel" == "$candidate" ]]; then supported=true; break; fi
done
if [[ "$supported" != true ]]; then
  echo "Missing or unsupported channel: $channel" >&2
  usage >&2
  exit 2
fi

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
tasks=()
if [[ "$clean" == true ]]; then tasks+=(':app:clean'); fi
tasks+=(':app:packageChannelRelease')
echo "Building internal release for channel: $channel (versions from app/build.gradle)"
exec ./gradlew -Plobster.build=internal "-Plobster.channel=$channel" "${tasks[@]}"
