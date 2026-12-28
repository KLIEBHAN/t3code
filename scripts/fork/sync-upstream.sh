#!/usr/bin/env bash
# Merges the newest upstream nightly tag into the fork branch and pushes it.
# The merge runs in a scratch worktree; the fork branch moves only after the
# result passes verify(). A conflict or failed verification gets one repair
# attempt by a model (merge-prompt.md). See FORK.md.
#
# Usage: scripts/fork/sync-upstream.sh [--no-push] [--no-assist]
# Exit codes: 0 merged or already current, 1 failed with the fork branch
# untouched, 2 wrong checkout state, 75 another sync is already running. A
# failed attempt stays in the scratch worktree until the next run.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
. scripts/fork/config.sh

push=1
assist=1
for arg in "$@"; do
  case "$arg" in
    --no-push) push=0 ;;
    --no-assist) assist=0 ;;
    *)
      echo "sync: unknown argument $arg" >&2
      exit 2
      ;;
  esac
done

# One sync at a time; protects the shared sync-worktree, report file, and branch advance.
if [ "${FORK_SYNC_LOCKED:-}" != 1 ]; then
  mkdir -p "$FORK_STATE_DIR"
  locked=0
  FORK_SYNC_LOCKED=1 lockf -s -k -t 0 "$FORK_STATE_DIR/sync-upstream.lock" \
    scripts/fork/sync-upstream.sh "$@" || locked=$?
  if [ "$locked" = 75 ]; then
    echo "sync: another sync is already running" >&2
    exit 75
  fi
  exit "$locked"
fi

if [ "$(git branch --show-current)" != "$FORK_BRANCH" ]; then
  echo "sync: check out $FORK_BRANCH first" >&2
  exit 2
fi
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "sync: uncommitted changes, nothing merged" >&2
  exit 2
fi

# Pushes the branch when origin lacks its head, which also retries a push that failed in an earlier run.
publish() {
  [ "$push" = 1 ] || return 0
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse -q --verify "refs/remotes/origin/$FORK_BRANCH" || true)" ]; then
    git push --quiet origin "$FORK_BRANCH" || echo "sync: the push to origin failed; the next run retries it" >&2
  fi
}

git fetch --quiet --no-tags upstream '+refs/tags/*:refs/tags/*'
tag="$(git tag --list 'v*-nightly.*' --sort=-creatordate | head -n 1)"
if [ -z "$tag" ]; then
  echo "sync: no upstream nightly tag found" >&2
  exit 1
fi
if git merge-base --is-ancestor "$tag" HEAD; then
  echo "sync: $FORK_BRANCH already contains $tag"
  publish
  exit 0
fi

checkout="$PWD"
worktree="$FORK_STATE_DIR/sync-worktree"
report="$FORK_STATE_DIR/sync-report.txt"
# Read before the merge, so a repair cannot widen what the fork may change.
owned_paths="$(git show "$FORK_BRANCH:scripts/fork/owned-paths.txt")"
install_command='vp i'
verify_commands=(
  'vp test run packages/provider-pi/src/server/adapter.test.ts packages/provider-pi/src/server/mcpExtensionSource.test.ts packages/provider-pi/src/server/piParallelToolOrder.fork.test.ts packages/shared/src/paletteSearch.test.ts packages/shared/src/orchestrationV2PendingBackgroundWork.test.ts packages/shared/src/paletteSearch.fork.test.ts packages/client-runtime/src/state/threadSearch.test.ts packages/client-runtime/src/state/threadVisits.test.ts packages/client-runtime/src/state/threadVisits.fork.test.ts packages/client-runtime/src/state/needsYou.fork.test.ts apps/desktop/src/app/DesktopUserData.test.ts apps/desktop/src/app/DesktopUserData.fork.test.ts apps/desktop/src/backend/DesktopBackendConfiguration.test.ts apps/server/src/auth/RpcAuthorization.fork.test.ts apps/server/src/forkDeviceUpdates.test.ts apps/server/src/mcp/toolkits/forkUpdates/handlers.test.ts apps/server/src/forkPhonePush/ForkPhonePush.test.ts apps/server/src/mcp/toolkits/forkPhonePush/handlers.test.ts apps/server/src/orchestration-v2/StoppedWatchNote.test.ts apps/server/src/orchestration-v2/UserQuestions.test.ts apps/server/src/orchestration-v2/ThreadStop.fork.test.ts apps/server/src/orchestration-v2/ThreadManagementService.fork.test.ts apps/server/src/orchestration-v2/runtimeLayer.fork.test.ts apps/server/src/pullRequest/pullRequestWatchSeed.test.ts apps/server/src/pullRequest/PullRequestWatchService.test.ts apps/server/src/orchestration-v2/PullRequestWatchRace.fork.test.ts apps/server/src/orchestration-v2/PullRequestWatchReactor.test.ts apps/server/src/orchestration-v2/pullRequestWatch.test.ts apps/web/src/components/chat/quickReplySuggestions.test.ts apps/web/src/components/composerGhostText.test.ts apps/web/src/components/CommandPalette.logic.fork.test.ts apps/web/src/components/Sidebar.logic.fork.test.ts apps/server/src/autoPullQuiet.fork.test.ts apps/server/src/historyRetention/trimToolOutput.test.ts apps/server/src/historyRetention/retentionPlan.test.ts apps/server/src/historyRetention/HistoryRetention.test.ts apps/server/src/historyRetention/sessionFiles.test.ts apps/server/src/orchestration-v2/StepRetention.fork.test.ts packages/provider-core/src/server/promptHardening.fork.test.ts apps/server/src/mcp/toolHardening.fork.test.ts apps/server/src/provider/AgentContextBudget.test.ts apps/server/src/provider/CodexDeveloperInstructions.test.ts evals/mcp-tool-use/chart-grading.fork.test.ts evals/mcp-tool-use/devices.test.ts'
  'vp test run scripts/fork/update-ios.test.ts'
  '(cd apps/mobile && vp test run --project unit app.config.test.ts app.config.fork.test.ts src/features/threads/composerSuggestions.test.ts src/features/keyboard/commandPaletteItems.test.ts src/features/keyboard/commandPaletteItems.fork.test.ts src/features/threads/threadList.test.ts src/features/threads/threadListV2.fork.test.ts)'
  '(cd apps/mobile && vp test run --project unit src/reactCompilerCoverage.test.ts -t "composerSuggestions|useComposerSuggestions|ComposerSuggestionBar|PromptSuggestionsBetaSection|ForkPhonePushSection|ThreadComposer|useForkThreadComposerSuggestions|ThreadDetailScreen|ThreadSettingsSections|HomeRouteScreen|HomeScreen|ThreadNavigationSidebar|WorkspaceListHeader|threadListV2|useThreadListV2|CommandPalette|HardwareKeyboardCommandProvider|QuestionAnswerSuggestions|QuestionAttachments|PendingUserInputCard|useQuestionOptionPress|ListChoiceRow|ThreadHeader|ThreadRouteScreen|use-thread-composer-state|InboxUpdates|InboxWork|NeedsYouSheet|NeedsYouRow|NeedsYouReplyField|NeedsYouHeaderButton|WaitingThreadRow|useNeedsYouAction|use-selected-thread-requests|ChildThreadApprovals|useThreadSuggestions|WorkspaceToolbar")'
  '(cd apps/mobile && vp test run --project react --project react-dom src/features/threads/useComposerSuggestions.test.tsx src/features/threads/ComposerSuggestionBar.test.tsx src/features/settings/PromptSuggestionsBetaSection.test.tsx)'
  # Upstream dropped its per-package typecheck tasks (its type check runs in the
  # lint pass now), so this runs their command in the packages the fork patches.
  'vp exec --fail-if-no-match --parallel --filter @t3tools/provider-pi --filter @t3tools/desktop --filter @t3tools/web --filter @t3tools/mobile --filter t3 -- effect-tsgo tsrs --noEmit'
  'vp run i18n:check'
)
check_commands="$(printf '%s\n' "$install_command" "${verify_commands[@]}")"

# Reuse sync-worktree across runs so gitignored node_modules and tool caches stay warm;
# fall back to recreating it cleanly if its checkout state cannot be reset.
prepare_worktree() {
  mkdir -p "$FORK_STATE_DIR"
  local common_dir wt_common_dir
  common_dir="$(git -C "$checkout" rev-parse --path-format=absolute --git-common-dir)"
  if [ -f "$worktree/.git" ]; then
    wt_common_dir="$(git -C "$worktree" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
    if [ "$wt_common_dir" = "$common_dir" ]; then
      git -C "$worktree" merge --abort 2>/dev/null || true
      git -C "$worktree" rebase --abort 2>/dev/null || true
      if git -C "$worktree" checkout --quiet --force --detach "$FORK_BRANCH" &&
        git -C "$worktree" reset --quiet --hard "$FORK_BRANCH" &&
        git -C "$worktree" clean --quiet -fd; then
        return 0
      fi
    fi
  fi
  git worktree remove --force "$worktree" 2>/dev/null || true
  rm -rf "$worktree"
  git worktree prune
  git worktree add --quiet --detach "$worktree" "$FORK_BRANCH"
}

prepare_worktree
cd "$worktree"

fail() {
  echo "sync: $1; the attempt is in $worktree, the report in $report" >&2
  exit 1
}

# Paths that differ from the upstream tag without being fork-owned.
foreign_paths() {
  local path pattern owned
  git diff --name-only "$tag" HEAD | while IFS= read -r path; do
    owned=0
    while IFS= read -r pattern; do
      case "$pattern" in '' | '#'*) continue ;; esac
      if [ "$path" = "$pattern" ] || { [[ $pattern == */ ]] && [[ $path == "$pattern"* ]]; }; then
        owned=1
        break
      fi
    done <<<"$owned_paths"
    [ "$owned" = 1 ] || echo "$path"
  done
}

# The merge is acceptable: only fork-owned paths differ from the tag, and the
# checks pass. Writes the reason to $report otherwise.
verify() {
  local foreign
  foreign="$(foreign_paths)"
  if [ -n "$foreign" ]; then
    printf 'The merge differs from %s outside the fork-owned paths:\n%s\n' "$tag" "$foreign" >"$report"
    return 1
  fi
  rm -f "$report.failed" "$report.out" "$report.out".*
  if ! bash -c "$install_command" </dev/null >"$report.out" 2>&1; then
    {
      printf 'This command failed:\n%s\n\nIts last output:\n' "$install_command"
      tail -n 120 "$report.out"
    } >"$report"
    rm -f "$report.out"
    return 1
  fi
  local pids=() i rc failed=0
  for i in "${!verify_commands[@]}"; do
    bash -c "${verify_commands[$i]}" </dev/null >"$report.out.$i" 2>&1 &
    pids+=("$!")
  done
  : >"$report.failed"
  for i in "${!pids[@]}"; do
    rc=0
    wait "${pids[$i]}" || rc=$?
    if [ "$rc" != 0 ]; then
      failed=1
      {
        printf 'This command failed:\n%s\n\nIts last output:\n' "${verify_commands[$i]}"
        tail -n 120 "$report.out.$i"
        printf '\n'
      } >>"$report.failed"
    fi
  done
  if [ "$failed" != 0 ]; then
    mv "$report.failed" "$report"
    rm -f "$report.out" "$report.out".*
    return 1
  fi
  rm -f "$report" "$report.failed" "$report.out" "$report.out".*
}

# One model run per sync. It edits and stages; this function commits.
repair() {
  [ "$assist" = 1 ] || return 1
  assist=0
  echo "sync: asking the model to repair: $1"
  local prompt
  prompt="$(cat "$checkout/scripts/fork/merge-prompt.md")

## Failure report

Upstream tag: $tag
$1

$(cat "$report")

After your fix these commands must pass:
$check_commands"
  if ! perl -e 'alarm shift; exec @ARGV or die "exec: $!"' "$FORK_MERGE_TIMEOUT_SECONDS" \
    pi --print --no-session --no-context-files --no-skills "${FORK_MERGE_PI_ARGS[@]}" "$prompt" </dev/null; then
    echo "sync: the model run failed or timed out" >&2
    return 1
  fi
  git add -A
  local path
  while IFS= read -r path; do
    if [ -f "$path" ] && grep -qE '^(<<<<<<<|>>>>>>>) ' "$path"; then
      echo "sync: $path still has conflict markers" >&2
      return 1
    fi
  done <<<"$conflicted"
  if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    git commit --quiet --no-verify --no-edit || return 1
  elif ! git diff --cached --quiet; then
    git commit --quiet --no-verify -m "fix(fork): adapt the fork patches to upstream $tag" || return 1
  fi
}

echo "sync: merging $tag"
conflicted=""
if ! git merge --quiet --no-edit -m "Merge upstream $tag into $FORK_BRANCH" "$tag" >"$report" 2>&1; then
  conflicted="$(git diff --name-only --diff-filter=U)"
  printf '\nConflicted files:\n%s\n' "$conflicted" >>"$report"
  repair "The merge stopped with conflicts." || fail "conflict merging $tag"
fi
if ! verify; then
  repair "The merge went through, but verification failed." || fail "verification failed after merging $tag"
  verify || fail "verification still fails after the repair"
fi

merged="$(git rev-parse HEAD)"
cd "$checkout"
git merge --quiet --ff-only "$merged"
# Keep sync-worktree warm (preserving gitignored node_modules) for faster subsequent syncs.
git -C "$worktree" checkout --quiet --force --detach "$merged" 2>/dev/null || true
publish
echo "sync: $FORK_BRANCH now contains $tag"
