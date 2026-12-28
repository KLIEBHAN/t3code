#!/usr/bin/env bash
# Fetches the build host's newest fork app into FORK_STAGED_APP, on a Mac that
# installs builds another Mac makes (setup.sh --build-host). update.sh installs
# it from there. Paths under local $HOME are resolved against the build host's
# $HOME so Macs with different usernames still find the build host's staged app.
# See FORK.md.
#
# Usage: scripts/fork/fetch-app.sh [--commit]
#   --commit  only print the commit of the build host's newest app; nothing
#             when the build host is not reachable
# Exit codes: 0 fetched, already current, or the build host is not reachable;
# 1 the build host has no app, the copy failed, or its signature is invalid;
# 2 no build host configured.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
. scripts/fork/config.sh

if [ -z "$FORK_BUILD_HOST" ]; then
  echo "fetch: no build host configured; see FORK.md" >&2
  exit 2
fi

ssh_options=(
  -o BatchMode=yes
  -o ConnectTimeout=5
  -o ServerAliveInterval=15
  -o ServerAliveCountMax=2
)
retry_delay="${FORK_FETCH_RETRY_DELAY_SECONDS:-5}"

# Resolve paths under local $HOME against the build host's $HOME so Macs with
# different usernames still find the build host's staged app.
home_prefix="${HOME%/}/"
remote_staged="$FORK_STAGED_APP"
remote_app_path="$FORK_APP_PATH"
if [ -n "${HOME%/}" ]; then
  case "$remote_staged" in
    "$home_prefix"*) remote_staged="\$HOME/${remote_staged#"$home_prefix"}" ;;
  esac
  case "$remote_app_path" in
    "$home_prefix"*) remote_app_path="\$HOME/${remote_app_path#"$home_prefix"}" ;;
  esac
fi

# The build host's waiting build if it has one, otherwise its installed app.
# Prints the path, then the commit.
probe="for app in \"$remote_staged\" \"$remote_app_path\"; do
  if [ -d \"\$app\" ]; then
    echo \"\$app\"
    plutil -extract T3ForkCommit raw \"\$app/Contents/Info.plist\"
    exit 0
  fi
done
exit 3"

remote_app=""
commit=""
probe_build_host() {
  local status=0 found=""
  found="$(ssh "${ssh_options[@]}" "$FORK_BUILD_HOST" "$probe" </dev/null 2>/dev/null)" || status=$?
  case "$status" in
    0)
      remote_app="$(sed -n 1p <<<"$found")"
      commit="$(sed -n 2p <<<"$found")"
      return 0
      ;;
    # ssh itself failed: away from the build host's network, or it is off.
    255) return 255 ;;
    *)
      echo "fetch: $FORK_BUILD_HOST has no fork app" >&2
      return 1
      ;;
  esac
}

probe_status=0
probe_build_host || probe_status=$?
case "$probe_status" in
  0) ;;
  255) exit 0 ;;
  *) exit 1 ;;
esac
if [ "${1:-}" = "--commit" ]; then
  echo "$commit"
  exit 0
fi
if [ "$commit" = "$(fork_app_commit "$FORK_STAGED_APP")" ] || [ "$commit" = "$(fork_app_commit "$FORK_APP_PATH")" ]; then
  exit 0
fi

echo "fetch: ${commit:0:10} from $FORK_BUILD_HOST"
incoming="$FORK_STATE_DIR/incoming/$FORK_APP_NAME.app"
rm -rf "$incoming"
mkdir -p "$incoming"
# Match unchanged files by content checksum: every build rewrites mtimes across
# the app bundle, which otherwise defeats --copy-dest reuse of Electron frameworks.
rsync_options=(-a --checksum --delete -e "ssh ${ssh_options[*]}")
# What the installed app already has is taken from it, not from the network.
[ ! -d "$FORK_APP_PATH" ] || rsync_options+=(--copy-dest="$FORK_APP_PATH")

copy_from_build_host() {
  rsync "${rsync_options[@]}" "$FORK_BUILD_HOST:$(printf '%q' "$remote_app")/" "$incoming/"
}

rsync_rc=0
copy_from_build_host || rsync_rc=$?
if [ "$rsync_rc" != 0 ]; then
  # Retry once on copy failure (e.g. sleep/wake SSH drop or build host moving staged app);
  # macOS openrsync and GNU rsync use different exit codes for transport drops.
  echo "fetch: copy from $FORK_BUILD_HOST interrupted (exit $rsync_rc); retrying once"
  if [ "${retry_delay:-0}" != 0 ]; then
    sleep "$retry_delay"
  fi
  reprobe_status=0
  probe_build_host || reprobe_status=$?
  case "$reprobe_status" in
    0)
      if [ "$commit" = "$(fork_app_commit "$FORK_STAGED_APP")" ] || [ "$commit" = "$(fork_app_commit "$FORK_APP_PATH")" ]; then
        rm -rf "$incoming"
        exit 0
      fi
      rsync_rc=0
      copy_from_build_host || rsync_rc=$?
      ;;
    255)
      rm -rf "$incoming"
      exit 0
      ;;
    *)
      rm -rf "$incoming"
      exit 1
      ;;
  esac
fi
if [ "$rsync_rc" != 0 ]; then
  rm -rf "$incoming"
  echo "fetch: the copy from $FORK_BUILD_HOST failed" >&2
  exit 1
fi
# The build host may have replaced its app during the copy.
if [ "$(fork_app_commit "$incoming")" != "$commit" ] || ! codesign --verify --deep --strict "$incoming" 2>/dev/null; then
  rm -rf "$incoming"
  echo "fetch: the copy is incomplete or its signature is invalid" >&2
  exit 1
fi

rm -rf "$FORK_STAGED_APP"
mkdir -p "$(dirname "$FORK_STAGED_APP")"
mv "$incoming" "$FORK_STAGED_APP"
if [ "${FORK_UPDATE_LOCKED:-}" != 1 ]; then fork_report_devices; fi
echo "fetch: staged $FORK_STAGED_APP"
