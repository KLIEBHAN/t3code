# Settings shared by the fork scripts. Source it from the repository root; see FORK.md.
# shellcheck shell=bash

FORK_BRANCH="${FORK_BRANCH:-pi-prompt-suggestions}"
FORK_APP_NAME="T3 Code (Fork)"
FORK_BUNDLE_ID=com.kliebhan.t3code-fork
FORK_APP_PATH="${FORK_APP_PATH:-/Applications/$FORK_APP_NAME.app}"
# Build output, the staged app, and logs.
FORK_STATE_DIR="${FORK_STATE_DIR:-$HOME/workspace/t3code-fork-build}"
FORK_STAGED_APP="$FORK_STATE_DIR/staged/$FORK_APP_NAME.app"
FORK_IOS_STAGED_DIR="$FORK_STATE_DIR/staged-ios"
FORK_IOS_STAGED_APP="$FORK_IOS_STAGED_DIR/T3CodeFork.app"
FORK_IOS_STAGED_META="$FORK_IOS_STAGED_DIR/meta.env"
FORK_IOS_INSTALLED_META="$FORK_STATE_DIR/ios-installed.env"
FORK_IOS_DERIVED_DATA="$FORK_STATE_DIR/ios-derived-data"
# Optional pinned iPhone UDID/name for automatic wireless iOS updates (git config fork.iosDevice).
FORK_IOS_DEVICE="${FORK_IOS_DEVICE:-$(git config --get fork.iosDevice || true)}"
FORK_IOS_AUTO_UPDATE="${FORK_IOS_AUTO_UPDATE:-$(git config --get fork.iosAutoUpdate || echo 1)}"
# Personal Team profiles last 7 days: renew staged build 48h before expiry and warn at 36h.
FORK_IOS_RENEW_BEFORE_HOURS="${FORK_IOS_RENEW_BEFORE_HOURS:-48}"
FORK_IOS_WARN_BEFORE_HOURS="${FORK_IOS_WARN_BEFORE_HOURS:-36}"
# Phone pushes for failures of the hourly run: setup.sh copies the bark and ntfy
# skill senders from FORK_SKILLS_DIR to FORK_PUSH_DIR.
FORK_SKILLS_DIR="${FORK_SKILLS_DIR:-$HOME/.pi/agent/skills}"
FORK_PUSH_DIR="$FORK_STATE_DIR/push"
# An Apple-issued identity from the login keychain. macOS ties the app's keychain
# and privacy grants to its team, so they survive every rebuild.
FORK_SIGN_IDENTITY="${FORK_SIGN_IDENTITY:-Apple Development: fabian.kliebhan@gmail.com (7VHQ3DW64R)}"
FORK_LAUNCHD_LABEL=com.kliebhan.t3code-fork.update
# Additional standalone T3 profile LaunchAgents running out of $FORK_APP_PATH.
FORK_PROFILE_AGENTS_DIR="${FORK_PROFILE_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
FORK_PROFILE_AGENT_GLOB="${FORK_PROFILE_AGENT_GLOB:-com.kliebhan.t3code-profile-*.plist}"
# update.sh restarts a running app for an update only between these hours, and
# only while no thread runs.
FORK_RESTART_FROM_HOUR="${FORK_RESTART_FROM_HOUR:-2}"
FORK_RESTART_BEFORE_HOUR="${FORK_RESTART_BEFORE_HOUR:-6}"
# Set on a Mac that installs another Mac's builds instead of making its own:
# the SSH host it fetches the app from. Stored in this checkout's git config.
FORK_BUILD_HOST="${FORK_BUILD_HOST:-$(git config --get fork.buildHost || true)}"
# Pi arguments for the model that repairs a failed merge.
FORK_MERGE_PI_ARGS=(
  --no-extensions -e "$HOME/.pi/agent/extensions/cpa.ts"
  --model "${FORK_MERGE_MODEL:-cpa/cpa-worker-plus}" --thinking high
)
FORK_MERGE_TIMEOUT_SECONDS=1800

# Pi's global npm extension prefix and companion autocomplete package kept current by update.sh.
FORK_PI_NPM_DIR="${FORK_PI_NPM_DIR:-$HOME/.pi/agent/npm}"
FORK_PI_AUTOCOMPLETE_PKG="${FORK_PI_AUTOCOMPLETE_PKG:-@kliebhan/pi-prompt-autocomplete}"

# launchd starts jobs with a bare PATH.
PATH="$HOME/.cargo/bin:$HOME/.pi/agent/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
# Vite+ provides vp and the Node version the repository pins. Only a Mac that builds has it.
VP_ENV="${VP_ENV:-$HOME/workspace/t3code-fork-toolchain/vite-plus/env}"
if [ -z "$FORK_BUILD_HOST" ] || [ -f "$VP_ENV" ]; then
  # shellcheck source=/dev/null
  . "$VP_ENV"
fi
export PATH
# launchd runs without LANG, which makes CocoaPods fail under Ruby with Encoding::CompatibilityError.
export LANG="${LANG:-en_US.UTF-8}"

# The commit an app bundle was built from, or nothing when the bundle is missing.
fork_app_commit() {
  plutil -extract T3ForkCommit raw "$1/Contents/Info.plist" 2>/dev/null || true
}

fork_app_version() {
  plutil -extract CFBundleShortVersionString raw "$1/Contents/Info.plist" 2>/dev/null || true
}

# The receiving Mac has no Node toolchain. Pass only public build fields to the reporter.
fork_report_devices() {
  local installed="$FORK_IOS_INSTALLED_META" staged="$FORK_IOS_STAGED_META"
  [ -d "$FORK_IOS_STAGED_APP" ] || staged=""
  python3 -I scripts/fork/device-updates.py "$FORK_STATE_DIR" \
    "$(fork_app_commit "$FORK_APP_PATH")" "$(fork_app_version "$FORK_APP_PATH")" \
    "$(fork_app_commit "$FORK_STAGED_APP")" "$(fork_app_version "$FORK_STAGED_APP")" \
    "$(fork_ios_meta_get "$installed" commit)" "$(fork_ios_meta_get "$installed" version)" \
    "$(fork_ios_meta_get "$staged" commit)" "$(fork_ios_meta_get "$staged" version)" \
    "$(fork_ios_meta_get "$installed" profile_expires)" "$(fork_ios_meta_get "$staged" profile_expires)" \
    || echo "update: could not refresh device status" >&2
}

fork_app_running() {
  # Executable paths, not arguments: a shell or editor that only names the app does not count.
  ps -axo comm= | grep -F "$FORK_APP_PATH/Contents/" >/dev/null
}

# The running app's main processes, one PID per line: those launchd started.
# An app started twice, each time with another T3 home, gives two.
fork_app_pids() {
  local pid env
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    env="$(ps eww -o command= -p "$pid" 2>/dev/null || true)"
    [ -n "$env" ] || continue
    # Detached Node helpers (such as the agent-device daemon) execute the app binary
    # with a non-empty ELECTRON_RUN_AS_NODE (including 0) and get reparented to PID 1.
    if [[ " $env " =~ [[:space:]]ELECTRON_RUN_AS_NODE=[^[:space:]] ]]; then
      continue
    fi
    printf '%s\n' "$pid"
  done < <(ps -axo pid=,ppid=,comm= | awk -v exe="$FORK_APP_PATH/Contents/MacOS/" '$2 == 1 && index($0, exe) { print $1 }')
}

# The T3 home a running app process was started with; ~/.t3 unless its
# environment names another.
fork_app_home() {
  local home
  home="$(ps eww -o command= -p "$1" | sed -n -E 's/.* T3CODE_HOME=//p' | sed -E 's/ [A-Za-z_][A-Za-z0-9_]*=.*//')"
  printf '%s\n' "${home:-$HOME/.t3}"
}

# How many runs are unfinished in a T3 home. Prints nothing when the database
# cannot be read, which callers must not take for zero.
fork_active_runs() {
  sqlite3 "file:$1/userdata/statev2.sqlite?mode=ro" \
    "select count(*) from orchestration_v2_projection_runs where status in ('preparing','queued','starting','running','waiting');" 2>/dev/null || true
}

# Loaded profile LaunchAgent plist paths (one per line) whose executable lives
# inside $FORK_APP_PATH.
fork_loaded_profile_plists() {
  local plist label program uid
  uid="$(id -u)"
  shopt -s nullglob
  for plist in "$FORK_PROFILE_AGENTS_DIR"/$FORK_PROFILE_AGENT_GLOB; do
    [ -f "$plist" ] || continue
    program="$(plutil -extract ProgramArguments.0 raw "$plist" 2>/dev/null || true)"
    case "$program" in
      "$FORK_APP_PATH/Contents/"*) ;;
      *) continue ;;
    esac
    label="$(plutil -extract Label raw "$plist" 2>/dev/null || true)"
    [ -n "$label" ] || continue
    if launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
      printf '%s\n' "$plist"
    fi
  done
  shopt -u nullglob
}

# The T3CODE_HOME configured in a profile LaunchAgent plist.
fork_profile_plist_home() {
  plutil -extract EnvironmentVariables.T3CODE_HOME raw "$1" 2>/dev/null || true
}

# Sends $3 with this Mac's name to the phone through the copied Bark/ntfy senders.
# $1 is the Bark event (info, fertig, rueckfrage, fehler), $2 is the ntfy priority.
fork_push_phone() {
  if [ ! -x "$FORK_PUSH_DIR/python3" ]; then
    echo "push: no Python for phone pushes; run scripts/fork/setup.sh" >&2
    return 0
  fi
  local message
  message="$(scutil --get ComputerName 2>/dev/null || hostname -s): $3"
  if [ -f "$FORK_PUSH_DIR/bark/scripts/send.py" ]; then
    "$FORK_PUSH_DIR/python3" "$FORK_PUSH_DIR/bark/scripts/send.py" --event "$1" --title "$FORK_APP_NAME" --message "$message" >/dev/null 2>&1 ||
      echo "push: the Bark push failed" >&2
  fi
  if [ -f "$FORK_PUSH_DIR/ntfy/scripts/publish.py" ]; then
    "$FORK_PUSH_DIR/python3" "$FORK_PUSH_DIR/ntfy/scripts/publish.py" --priority "$2" --title "$FORK_APP_NAME" --message "$message" >/dev/null 2>&1 ||
      echo "push: the ntfy push failed" >&2
  fi
}

# Reads key=$2 from a plain key=value metadata file $1 without sourcing it.
fork_ios_meta_get() {
  [ -f "$1" ] || return 0
  awk -F= -v key="$2" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' "$1"
}

# Atomically writes key=value pairs ($2..) to $1.
fork_ios_meta_write() {
  local target="$1"
  shift
  mkdir -p "$(dirname "$target")"
  printf '%s\n' "$@" >"$target.tmp" && mv "$target.tmp" "$target"
}

# Unix epoch expiration of an iOS .app bundle or .mobileprovision file, or empty.
fork_ios_profile_expires() {
  local profile="$1" raw
  if [ -d "$profile" ]; then
    profile="$profile/embedded.mobileprovision"
  fi
  [ -f "$profile" ] || return 0
  raw="$(security cms -D -i "$profile" 2>/dev/null | plutil -extract ExpirationDate raw - 2>/dev/null || true)"
  [ -n "$raw" ] || return 0
  python3 -c '
import datetime, sys
dt = datetime.datetime.fromisoformat(sys.argv[1].replace("Z", "+00:00"))
print(int(dt.timestamp()))
' "$raw" 2>/dev/null || true
}

# Runs $2.. in its own process group with a $1-second deadline (exits 124 on timeout).
fork_run_with_timeout() {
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
  ' "$@"
}

# Resolves a paired physical iOS device UDID via devicectl.
# With $1, matches exact UDID or name; without $1, succeeds only if exactly one paired physical iOS device exists.
fork_ios_resolve_device() {
  local query="${1:-}"
  xcrun devicectl list devices --json-output - 2>/dev/null | python3 -c '
import json, sys
query = sys.argv[1]
try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(0)
devices = []
for dev in data.get("result", {}).get("devices", []):
    props = dev.get("properties") or {}
    hw = props.get("hardware") or dev.get("hardwareProperties") or {}
    conn = props.get("connection") or dev.get("connectionProperties") or {}
    state = props.get("state") or dev.get("deviceProperties") or {}
    if hw.get("reality") != "physical" or hw.get("platform") != "iOS" or conn.get("pairingState") != "paired":
        continue
    udid = hw.get("udid") or ""
    name = state.get("name") or ""
    if not udid:
        continue
    if query:
        if udid == query or name == query:
            print(udid)
            sys.exit(0)
    else:
        devices.append(udid)
if not query and len(devices) == 1:
    print(devices[0])
' "$query" 2>/dev/null || true
}
