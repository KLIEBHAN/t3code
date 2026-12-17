#!/usr/bin/env bash
# One update run for the fork app: sync with upstream, build when the branch
# has no matching build, and install the build while the app is closed. A
# running app is not replaced. At night, while no thread runs, it is quit,
# updated, and started again; otherwise its build waits for the next run. See
# FORK.md.
#
# With fork.buildHost set (setup.sh --build-host), this Mac neither syncs nor
# builds: every run fetches the build host's newest app (fetch-app.sh).
#
# Usage: scripts/fork/update.sh [--scheduled] [--restart] [--install-only]
#   --scheduled     launchd mode, started every hour: sync with upstream at most
#                   once a day, from 04:00; every run builds fork commits merged on
#                   origin and installs a waiting build.
#   --restart       restart a running app for a waiting build now, whatever the
#                   hour and whether threads run; the Dock applet asks first.
#   --install-only  only install an already staged build; skip remote checks,
#                   script sync, upstream merge, fetch, and build.
# Exit codes: 0 done, 1 sync, build, fetch, or install failed, 2 wrong checkout state.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
. scripts/fork/config.sh

# One run at a time. lockf holds the lock for the child and the kernel releases
# it when that process ends, however it ends.
if [ "${FORK_UPDATE_LOCKED:-}" != 1 ]; then
  mkdir -p "$FORK_STATE_DIR/logs"
  # Puts the time in front of every line of the run, stderr included, for the
  # log. It ignores the signals that stop a run and reads until update.sh has
  # exited: a closed pipe would end update.sh before it brings the app back.
  stamp_lines() {
    trap '' TERM INT HUP
    local line
    while IFS= read -r line || [ -n "$line" ]; do
      printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$line"
    done
  }
  status=0
  {
    # A Mac that installs another Mac's builds moves these scripts before it
    # fetches, so an app never meets scripts older than itself: to the fork
    # branch's head when that contains the app it is about to fetch, as on the
    # build host, otherwise to the app's own commit. The head keeps script changes
    # merged since the last build, such as a new applet, from going back until
    # the next build. Away from the build host they stay with the app this Mac
    # has. Here, before the locked run starts, no script of this run is mid-read:
    # bash has parsed this whole block already. Another run that holds
    # update.lock reads its scripts as it goes, so the move happens inside the
    # locked run, before it starts update.sh: one lock covers both, and while
    # another run holds it this run reports busy and moves nothing.
    install_only=0
    for arg in "$@"; do
      if [ "$arg" = "--install-only" ]; then
        install_only=1
      fi
    done
    move_to=""
    if [ "$install_only" = 0 ] && [ -n "$FORK_BUILD_HOST" ] && [ "$(git branch --show-current)" = "$FORK_BRANCH" ]; then
      wanted="$(scripts/fork/fetch-app.sh --commit 2>/dev/null || true)"
      [ -n "$wanted" ] || wanted="$(fork_app_commit "$FORK_STAGED_APP")"
      [ -n "$wanted" ] || wanted="$(fork_app_commit "$FORK_APP_PATH")"
      target=""
      if [ -z "$wanted" ]; then
        :
      elif ! git fetch --quiet --depth 1 origin "$wanted"; then
        echo "update: could not fetch the scripts of ${wanted:0:10}" >&2
      else
        target="$wanted"
        # The checkout is shallow; 50 commits reach any recent build, and a build
        # beyond them is treated as not contained, which keeps its commit.
        if git fetch --quiet --depth 50 origin "$FORK_BRANCH" && git merge-base --is-ancestor "$wanted" FETCH_HEAD 2>/dev/null; then
          target="$(git rev-parse FETCH_HEAD)"
        fi
      fi
      # An app built before this Mac's role existed has no scripts for it; keep the current ones.
      if [ -n "$target" ] && [ "$target" != "$(git rev-parse HEAD)" ] && [ -n "$(git ls-tree --name-only "$target" scripts/fork/fetch-app.sh)" ]; then
        move_to="$target"
      fi
    fi
    locked=0
    was_locked=0
    # $1 is the commit to move the scripts to, or empty; $2 the branch; the rest goes to update.sh.
    # shellcheck disable=SC2016
    FORK_UPDATE_LOCKED=1 lockf -s -k -t 0 "$FORK_STATE_DIR/update.lock" bash -c '
      if [ -n "$1" ]; then
        git checkout --quiet -B "$2" "$1" || echo "update: could not move the scripts to ${1:0:10}" >&2
      fi
      shift 2
      exec scripts/fork/update.sh "$@"
    ' move-scripts "$move_to" "$FORK_BRANCH" "$@" || locked=$?
    if [ "$locked" = 75 ]; then
      echo "update: another run is active"
      was_locked=1
      locked=0
    fi
    # Run the iOS update outside update.lock with a bounded process-group timeout so an iOS
    # build never makes the macOS Dock applet report busy or leaves hung child processes behind.
    if [ "$install_only" = 0 ] && [ "$was_locked" = 0 ] && [ "$locked" != 2 ] && [ -z "$FORK_BUILD_HOST" ] && [ -x scripts/fork/update-ios.sh ]; then
      case " $* " in
        *" --scheduled "*)
          # Write to a regular file instead of the stamp_lines pipe so resident Xcode daemons
          # (such as SWBBuildService) inheriting stdout/stderr can never hold the pipe open.
          ios_run_log="$(mktemp "$FORK_STATE_DIR/logs/update-ios-run.XXXXXX")"
          trap 'rm -f "${ios_run_log:-}"' EXIT
          ios_rc=0
          perl -MPOSIX=WNOHANG -e '
            my ($t, @cmd) = @ARGV;
            my $pid = fork();
            die "fork: $!" unless defined $pid;
            if ($pid == 0) { setpgrp(0, 0); exec @cmd or die "exec: $!"; }
            my $timed_out = 0;
            my $stop = sub {
              kill "TERM", -$pid;
              my $end = time + 5;
              while (time < $end) { last if waitpid($pid, WNOHANG) == $pid; select(undef, undef, undef, 0.1); }
              kill "KILL", -$pid;
            };
            $SIG{ALRM} = sub { $timed_out = 1; $stop->(); };
            $SIG{TERM} = $SIG{INT} = sub { $stop->(); exit 143; };
            alarm($t);
            waitpid($pid, 0);
            alarm(0);
            exit(124) if $timed_out;
            exit($? == -1 ? 1 : ($? & 127 ? 128 + ($? & 127) : $? >> 8));
          ' 3600 scripts/fork/update-ios.sh --scheduled </dev/null >"$ios_run_log" 2>&1 || ios_rc=$?
          cat "$ios_run_log" 2>/dev/null || true
          rm -f "$ios_run_log"
          ios_run_log=""
          if [ "$ios_rc" != 0 ]; then
            echo "update: iOS update step reported a failure" >&2
          fi
          ;;
      esac
    fi
    exit "$locked"
  } 2>&1 | stamp_lines || status=$?
  exit "$status"
fi

scheduled=0
restart_now=0
install_only=0
for arg in "$@"; do
  case "$arg" in
    --scheduled) scheduled=1 ;;
    --restart) restart_now=1 ;;
    --install-only) install_only=1 ;;
    *)
      echo "update: unknown argument $arg" >&2
      exit 2
      ;;
  esac
done

# Best effort: a banner on this Mac. The log has the details.
notify() {
  osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "T3 Code (Fork)"' -e 'end run' "$1" >/dev/null 2>&1 || true
}

# Sends $3 with the Mac's name to the phone through the senders setup.sh
# copied: Bark with event $1, ntfy with priority $2. Only scheduled runs push;
# nobody watches them. A push that fails leaves a line in the log.
push() {
  [ "$scheduled" = 1 ] || return 0
  fork_push_phone "$1" "$2" "$3"
}

# A failure: the banner, and in a scheduled run also a push.
alert() {
  notify "$1"
  push fehler 4 "$1"
}

# "Nightly 4774 vom 16.11.2026" for "0.1.10-nightly.20261116.4774"; other versions unchanged.
version_label() {
  if [[ "$1" =~ -nightly\.([0-9]{4})([0-9]{2})([0-9]{2})\.([0-9]+)$ ]]; then
    echo "Nightly ${BASH_REMATCH[4]} vom ${BASH_REMATCH[3]}.${BASH_REMATCH[2]}.${BASH_REMATCH[1]}"
  else
    echo "$1"
  fi
}

# Anything this checkout builds gets installed, so it has to be the fork branch.
warned="$FORK_STATE_DIR/branch-warned"
if [ "$(git branch --show-current)" != "$FORK_BRANCH" ]; then
  echo "update: check out $FORK_BRANCH first" >&2
  # Only a scheduled run marks a failure as announced: a manual run's banner
  # reaches no phone, so it must not silence the scheduled push.
  if [ ! -f "$warned" ]; then
    [ "$scheduled" = 0 ] || touch "$warned"
    alert "Kein Update: Der Checkout steht nicht auf $FORK_BRANCH."
  fi
  exit 2
fi
rm -f "$warned"

status=0
stamp="$FORK_STATE_DIR/last-sync"
full=1
if [ "$scheduled" = 1 ]; then
  age=$(($(date +%s) - $(cat "$stamp" 2>/dev/null || echo 0)))
  if [ "$((10#$(date +%H)))" -lt 4 ] || [ "$age" -lt $((20 * 3600)) ]; then
    full=0
  fi
fi

# Fast-forwards the checkout to fork commits merged on origin, before the daily
# sync too, so upstream is never merged into a stale branch. A checkout that has
# diverged from origin stays as it is and is announced once per origin commit.
follow_origin() {
  local diverged="$FORK_STATE_DIR/origin-diverged" remote
  git fetch --quiet origin "$FORK_BRANCH" 2>/dev/null || return 0
  remote="$(git rev-parse FETCH_HEAD)"
  if git merge-base --is-ancestor "$remote" HEAD; then
    rm -f "$diverged"
  elif git merge-base --is-ancestor HEAD "$remote"; then
    git merge --quiet --ff-only "$remote" || echo "update: could not fast-forward to origin" >&2
    rm -f "$diverged"
  else
    echo "update: the checkout and origin/$FORK_BRANCH have diverged; merge them by hand" >&2
    if [ "$(cat "$diverged" 2>/dev/null)" != "$remote" ]; then
      echo "$remote" >"$diverged"
      alert "Checkout und origin/$FORK_BRANCH sind auseinandergelaufen; neue Fork-Änderungen werden erst nach einem Merge gebaut."
    fi
  fi
}

# Builds HEAD unless it is staged or installed already, or differs from that
# build only in scripts/fork/ and Markdown, and announces the build:
# one push per build reaches the phone for every Mac, because only this Mac
# builds and the others fetch from it. With "once", a head whose build failed
# is not tried again until it changes, so an hourly run alerts once.
build_head() {
  local head failed="$FORK_STATE_DIR/build-failed" built
  head="$(git rev-parse HEAD)"
  if [ "$(fork_app_commit "$FORK_STAGED_APP")" = "$head" ] || [ "$(fork_app_commit "$FORK_APP_PATH")" = "$head" ]; then
    return 0
  fi
  # Updater scripts, mobile-only changes, and docs are not part of the macOS app.
  local built_from changed
  built_from="$(fork_app_commit "$FORK_STAGED_APP")"
  [ -n "$built_from" ] || built_from="$(fork_app_commit "$FORK_APP_PATH")"
  if [ -n "$built_from" ] && changed="$(git diff --no-renames --name-only "$built_from" "$head" 2>/dev/null)" &&
    [ -n "$changed" ] && ! grep -qvE '^(apps/mobile|scripts/fork)/|\.md$' <<<"$changed"; then
    return 0
  fi
  if [ "${1:-}" = once ] && [ "$(cat "$failed" 2>/dev/null)" = "$head" ]; then
    return 0
  fi
  if scripts/fork/build-app.sh; then
    rm -f "$failed"
    built="$(plutil -extract CFBundleShortVersionString raw "$FORK_STAGED_APP/Contents/Info.plist" 2>/dev/null || true)"
    push info 3 "Neuer Build${built:+: $(version_label "$built")}. Installieren mit „T3 Code Fork Update“, sonst nachts, sobald kein Thread läuft."
  else
    echo "$head" >"$failed"
    status=1
    alert "Der Build ist fehlgeschlagen. Log: $FORK_STATE_DIR/logs"
  fi
}

# Keeps @kliebhan/pi-prompt-autocomplete current when installed in Pi's npm dir.
# Checks the npm registry via curl first so hourly runs skip spawning npm when
# already current, never downgrades local/dev versions, and never fails the app update.
update_pi_autocomplete() {
  local pkg_json="$FORK_PI_NPM_DIR/node_modules/$FORK_PI_AUTOCOMPLETE_PKG/package.json"
  [ -f "$pkg_json" ] || return 0
  command -v npm >/dev/null 2>&1 || return 0

  local installed encoded latest
  installed="$(python3 -c '
import json, sys
try:
    print(json.load(open(sys.argv[1])).get("version", ""))
except Exception:
    pass
' "$pkg_json" 2>/dev/null || true)"
  [ -n "$installed" ] || return 0

  encoded="${FORK_PI_AUTOCOMPLETE_PKG//\//%2f}"
  latest="$(curl -fsSL --max-time 5 "https://registry.npmjs.org/$encoded/latest" 2>/dev/null | python3 -c '
import json, sys
try:
    print(json.load(sys.stdin).get("version", ""))
except Exception:
    pass
' 2>/dev/null || true)"
  [ -n "$latest" ] || return 0

  if ! python3 -c '
import re, sys
def parse(v):
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$", v)
    if not m:
        return None
    pre = tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in m.group(4).split(".")) if m.group(4) else ()
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), 0 if m.group(4) else 1, pre)
a, b = parse(sys.argv[1]), parse(sys.argv[2])
sys.exit(0 if a and b and b > a else 1)
' "$installed" "$latest"; then
    return 0
  fi

  if npm --prefix "$FORK_PI_NPM_DIR" install --prefer-online --no-audit --no-fund --fetch-retries=1 --fetch-timeout=15000 "$FORK_PI_AUTOCOMPLETE_PKG@$latest" >/dev/null 2>&1; then
    echo "update: updated $FORK_PI_AUTOCOMPLETE_PKG $installed -> $latest"
  else
    echo "update: could not update $FORK_PI_AUTOCOMPLETE_PKG from $installed to $latest" >&2
  fi
}

if [ "$install_only" = 1 ]; then
  :
else
  update_pi_autocomplete
  if [ -n "$FORK_BUILD_HOST" ]; then
    # Runs every hour, so a lasting failure is announced once, as for the branch above.
    failed="$FORK_STATE_DIR/fetch-failed"
    if scripts/fork/fetch-app.sh; then
      rm -f "$failed"
    else
      status=1
      if [ ! -f "$failed" ]; then
        [ "$scheduled" = 0 ] || touch "$failed"
        alert "Das Update ließ sich nicht von $FORK_BUILD_HOST holen. Log: $FORK_STATE_DIR/logs"
      fi
    fi
  else
    follow_origin
    if [ "$full" = 1 ]; then
      # Only scheduled runs advance last-sync so manual checks and --restart runs
      # never shift the next 04:00 daily sync window.
      [ "$scheduled" = 0 ] || date +%s >"$stamp"
      echo "update: daily sync and build"
      if ! scripts/fork/sync-upstream.sh; then
        status=1
        alert "Upstream ließ sich nicht einspielen. Log: $FORK_STATE_DIR/logs"
      fi
      build_head
    else
      # Between daily syncs, fork changes merged on origin are built within the hour.
      build_head once
    fi
  fi
fi

# Quits the app process $1 the way the Dock does. Upstream answers the first
# signal with a clean shutdown and ends a stalled one on a second signal after
# ten seconds.
stop_app() {
  local attempt wait
  for attempt in 1 2; do
    kill -TERM "$1" 2>/dev/null || true
    for ((wait = 0; wait < 30; wait++)); do
      fork_app_running || return 0
      sleep 1
    done
  done
  return 1
}

# Starts the app on the T3 home $1 with the environment the Dock gives it:
# `open` hands its own environment to the app, and this script's has the build
# toolchain on PATH.
start_app() {
  local environment=(HOME="$HOME" USER="$USER" LOGNAME="${LOGNAME:-$USER}" SHELL="${SHELL:-/bin/zsh}"
    TMPDIR="${TMPDIR:-/tmp}" PATH=/usr/bin:/bin:/usr/sbin:/sbin)
  [ -z "${SSH_AUTH_SOCK:-}" ] || environment+=(SSH_AUTH_SOCK="$SSH_AUTH_SOCK")
  [ "$1" = "$HOME/.t3" ] || environment+=(T3CODE_HOME="$1")
  env -i "${environment[@]}" open -g -a "$FORK_APP_PATH"
}

# Brings back an app and any profile LaunchAgents this run stopped. Also the
# exit handler, so a step that fails after stopping cannot leave them down.
quit_home=""
stopped_profile_plists=()

stop_profile_agents() {
  local plist uid
  uid="$(id -u)"
  for plist in "$@"; do
    stopped_profile_plists+=("$plist")
    launchctl bootout "gui/$uid" "$plist" >/dev/null 2>&1 || true
  done
}

start_profile_agents() {
  local plist label uid attempt
  uid="$(id -u)"
  for plist in "$@"; do
    label="$(plutil -extract Label raw "$plist" 2>/dev/null || true)"
    if [ -n "$label" ] && launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
      continue
    fi
    for attempt in 1 2 3 4 5; do
      if launchctl bootstrap "gui/$uid" "$plist" >/dev/null 2>&1; then
        break
      fi
      if [ -n "$label" ] && launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
    if [ -n "$label" ] && ! launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
      echo "update: could not start profile agent $label again" >&2
      alert "Das Profil $label ließ sich nach dem Update nicht wieder starten."
    fi
  done
}

relaunch() {
  if [ -n "$quit_home" ]; then
    local home="$quit_home"
    quit_home=""
    if ! start_app "$home"; then
      echo "update: could not start $FORK_APP_NAME again" >&2
      alert "Die App ließ sich nach dem Update nicht wieder starten."
    fi
  fi
  if [ "${#stopped_profile_plists[@]}" -gt 0 ]; then
    local plists=("${stopped_profile_plists[@]}")
    stopped_profile_plists=()
    start_profile_agents "${plists[@]}"
  fi
}
trap relaunch EXIT
# A stopped run still brings the app back: `exit` runs the EXIT trap.
trap 'exit 1' TERM INT HUP

staged="$(fork_app_commit "$FORK_STAGED_APP")"
if [ -n "$staged" ] && [ "$staged" != "$(fork_app_commit "$FORK_APP_PATH")" ]; then
  hour="$((10#$(date +%H)))"
  pids="$(fork_app_pids)"
  pid_count=0
  [ -z "$pids" ] || pid_count="$(wc -l <<<"$pids" | tr -d ' ')"
  profile_plists=()
  while IFS= read -r plist; do
    [ -n "$plist" ] && profile_plists+=("$plist")
  done < <(fork_loaded_profile_plists)
  profiles_idle=1
  if [ "${#profile_plists[@]}" -gt 0 ]; then
    for plist in "${profile_plists[@]}"; do
      profile_home="$(fork_profile_plist_home "$plist")"
      if [ -z "$profile_home" ] || [ "$(fork_active_runs "$profile_home")" != 0 ]; then
        profiles_idle=0
        break
      fi
    done
  fi
  can_restart=0
  if [ "$restart_now" = 1 ] ||
    { [ "$hour" -ge "$FORK_RESTART_FROM_HOUR" ] && [ "$hour" -lt "$FORK_RESTART_BEFORE_HOUR" ]; }; then
    can_restart=1
  fi
  stop_attempted=0
  restart_error=""
  # One app only: with two, the homes and their threads cannot be told apart by one check.
  if [ "$pid_count" = 1 ] && [ "$can_restart" = 1 ]; then
    app_home="$(fork_app_home "$pids")"
    if [ "$restart_now" = 1 ] || { [ "$(fork_active_runs "$app_home")" = 0 ] && [ "$profiles_idle" = 1 ]; }; then
      echo "update: restarting $FORK_APP_NAME on $app_home for the update"
      stop_attempted=1
      # Set first: a run stopped while the app quits must still bring it back.
      quit_home="$app_home"
      if [ "${#profile_plists[@]}" -gt 0 ]; then
        stop_profile_agents "${profile_plists[@]}"
      fi
      if ! stop_app "$pids"; then
        if kill -0 "$pids" 2>/dev/null; then
          restart_error="update: could not restart $FORK_APP_NAME: app did not quit"
        else
          restart_error="update: could not install $FORK_APP_NAME: another process still uses the app bundle"
        fi
      fi
    fi
  elif [ "$pid_count" = 0 ] && [ "${#profile_plists[@]}" -gt 0 ] && [ "$can_restart" = 1 ]; then
    if [ "$restart_now" = 1 ] || [ "$profiles_idle" = 1 ]; then
      echo "update: restarting ${#profile_plists[@]} profile agent(s) for the update"
      stop_attempted=1
      stop_profile_agents "${profile_plists[@]}"
      for ((wait = 0; wait < 30; wait++)); do
        fork_app_running || break
        sleep 1
      done
      if fork_app_running; then
        restart_error="update: could not install $FORK_APP_NAME: another process still uses the app bundle"
      fi
    fi
  elif [ "$restart_now" = 1 ] && fork_app_running; then
    if [ "$pid_count" -gt 1 ]; then
      restart_error="update: could not restart $FORK_APP_NAME: $pid_count app instances are running"
    else
      restart_error="update: could not restart $FORK_APP_NAME: no single launchd app process found while the app bundle is in use"
    fi
  fi

  incoming="$FORK_APP_PATH.incoming"
  previous="$FORK_APP_PATH.previous"
  rm -rf "$incoming" "$previous"
  # Copy next to the target first, so the swap itself is two renames. The check
  # comes after the copy: an app started during the copy keeps its bundle.
  copied=0
  if ! fork_app_running; then
    echo "update: installing ${staged:0:10}"
    ditto "$FORK_STAGED_APP" "$incoming"
    copied=1
    restart_error=""
  fi
  if [ "$copied" = 0 ] || fork_app_running; then
    rm -rf "$incoming"
    if [ "$stop_attempted" = 1 ]; then
      if [ -n "$pids" ] && kill -0 "$pids" 2>/dev/null; then
        quit_home=""
        restart_error="update: could not restart $FORK_APP_NAME: app did not quit"
      elif [ -n "$(fork_app_pids)" ]; then
        quit_home=""
      fi
    fi
    if [ -n "$restart_error" ]; then
      echo "$restart_error" >&2
    elif [ "$restart_now" = 1 ]; then
      echo "update: could not install $FORK_APP_NAME: app started again before install completed" >&2
    fi
    if [ "$restart_now" = 1 ]; then
      status=1
    fi
    echo "update: a new build waits until $FORK_APP_NAME is closed or idle at night"
    if [ "$(cat "$FORK_STATE_DIR/announced" 2>/dev/null)" != "$staged" ]; then
      echo "$staged" >"$FORK_STATE_DIR/announced"
      notify "Update bereit. Es wird nachts installiert, wenn kein Thread läuft, oder sobald die App beendet ist."
    fi
  else
    # The installed app stays reachable as $previous until the new one is in place.
    [ ! -d "$FORK_APP_PATH" ] || mv "$FORK_APP_PATH" "$previous"
    if mv "$incoming" "$FORK_APP_PATH"; then
      rm -rf "$previous" "$FORK_STAGED_APP"
      version="$(plutil -extract CFBundleShortVersionString raw "$FORK_APP_PATH/Contents/Info.plist")"
      echo "update: installed $version (${staged:0:10})"
      notify "Aktualisiert auf $version."
    else
      [ ! -d "$previous" ] || mv "$previous" "$FORK_APP_PATH"
      status=1
      echo "update: could not move the new build into place; the installed app is unchanged" >&2
      alert "Das Update ließ sich nicht installieren. Log: $FORK_STATE_DIR/logs"
    fi
  fi
  relaunch
fi

# The applet's source moves with these scripts; a failure here leaves the old applet working.
scripts/fork/install-applet.sh --if-changed || echo "update: could not refresh the Dock applet" >&2
exit "$status"
