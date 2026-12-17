#!/usr/bin/env bash
# One update.sh run for the Dock app (update-app.swift). The app starts it in
# the background and only watches, so closing the app cannot stop the update.
# Output streams into update.log as the run goes.
#
# While it runs, $FORK_STATE_DIR/manual-progress.<run> holds the current step
# for the app as `<step of 4>|<text>`. At the end
# $FORK_STATE_DIR/manual-result.<run> holds the summary. <run> is MANUAL_RUN_ID,
# which the app picks for each run, so a run it stopped watching cannot
# answer for a later one; the app deletes such a run's files when it starts
# the next one:
#   status=<installed|waiting|current|busy|failed> version=<version> current=<version> runs=<n> host=<build host>
# `version` is the new build for `waiting`, otherwise the installed app;
# `current` is the app that was installed before the run. `waiting` means a
# build is ready but the app runs; `runs` counts its unfinished runs, which a
# restart would interrupt, and is empty when unknown. `host` is the build Mac
# this Mac fetches from, empty on the build Mac itself.
#
# Usage: scripts/fork/manual-update.sh [--restart]
set -uo pipefail

cd "$(dirname "$0")/../.."
. scripts/fork/config.sh

restart=0
for arg in "$@"; do
  if [ "$arg" = "--restart" ]; then
    restart=1
  fi
done

log="$FORK_STATE_DIR/logs/update.log"
run_id="${MANUAL_RUN_ID:-last}"
progress="$FORK_STATE_DIR/manual-progress.$run_id"
result="$FORK_STATE_DIR/manual-result.$run_id"
mkdir -p "$(dirname "$log")"
if [ "$restart" = 1 ]; then
  echo "4|Installiert die neue Version …" >"$progress"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] update: manual run (--restart)" >>"$log"
else
  echo "1|Prüft auf neue Versionen …" >"$progress"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] update: manual run" >>"$log"
fi
before="$(fork_app_commit "$FORK_APP_PATH")"
version_of() {
  plutil -extract CFBundleShortVersionString raw "$1/Contents/Info.plist" 2>/dev/null || true
}
current="$(version_of "$FORK_APP_PATH")"

# Every line goes to the log; a few also become the progress line. The last
# line is update.sh's exit code, added below.
busy=0
code=1
while IFS= read -r line; do
  case "$line" in
    "manual: exit "*)
      code="${line#manual: exit }"
      continue
      ;;
  esac
  printf '%s\n' "$line" >>"$log"
  # update.sh puts the time in front: [YYYY-MM-DD HH:MM:SS] <message>
  case "${line#\[*\] }" in
    "update: another run is active"*) busy=1 ;;
    "sync: merging "*) echo "2|Spielt die neue Upstream-Version ein …" >"$progress" ;;
    "sync: asking the model"*) echo "2|Löst einen Merge-Konflikt mit KI …" >"$progress" ;;
    "build: "*" at "*) echo "3|Baut die App (2–3 Minuten) …" >"$progress" ;;
    "fetch: "*" from "*) echo "3|Lädt die neue Version vom Build-Mac …" >"$progress" ;;
    "update: restarting "*) echo "4|Beendet die App für das Update …" >"$progress" ;;
    "update: installing "*) echo "4|Installiert die neue Version …" >"$progress" ;;
  esac
done < <(
  if [ "$restart" = 1 ]; then
    scripts/fork/update.sh --install-only "$@" 2>&1
  else
    scripts/fork/update.sh "$@" 2>&1
  fi
  echo "manual: exit $?"
)

installed="$(fork_app_commit "$FORK_APP_PATH")"
staged="$(fork_app_commit "$FORK_STAGED_APP")"
runs=""
pids="$(fork_app_pids)"
run_homes=()
if [ -n "$pids" ] && [ "$(wc -l <<<"$pids" | tr -d ' ')" = 1 ]; then
  run_homes+=("$(fork_app_home "$pids")")
fi
while IFS= read -r plist; do
  [ -n "$plist" ] && run_homes+=("$(fork_profile_plist_home "$plist")")
done < <(fork_loaded_profile_plists)
if [ "${#run_homes[@]}" -gt 0 ]; then
  total_runs=0
  runs_ok=1
  for home in "${run_homes[@]}"; do
    count=""
    [ -n "$home" ] && count="$(fork_active_runs "$home")"
    if [[ "$count" =~ ^[0-9]+$ ]]; then
      total_runs=$((total_runs + count))
    else
      runs_ok=0
      break
    fi
  done
  [ "$runs_ok" = 1 ] && runs="$total_runs"
fi

if [ "$busy" = 1 ]; then
  status=busy
elif [ "$code" != 0 ]; then
  status=failed
elif [ -n "$staged" ] && [ "$staged" != "$installed" ]; then
  status=waiting
elif [ "$installed" != "$before" ]; then
  status=installed
else
  status=current
fi
if [ "$status" = waiting ]; then
  version="$(version_of "$FORK_STAGED_APP")"
else
  version="$(version_of "$FORK_APP_PATH")"
fi
summary="status=$status version=$version current=$current runs=$runs host=$FORK_BUILD_HOST"
# Written in one step, so the app never reads half a line.
printf '%s\n' "$summary" >"$result.tmp" && mv "$result.tmp" "$result"
rm -f "$progress"
echo "$summary"
