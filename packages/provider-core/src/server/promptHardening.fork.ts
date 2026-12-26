/**
 * Fork-owned prompt hardening kept separate from upstream instruction templates
 * so daily upstream merges stay conflict-free and `agentContextBudget.json`
 * stays untouched.
 */

export const FORK_ORCHESTRATION_HARDENING_LINE =
  '- Local `delegate_task` in this thread\'s project: omit `target.projectId` and `target.environmentId` (passing `target.projectId` locally fails). Pass `target.options` as a JSON object (e.g. `{"thinking":"high"}`), not a string array. Across all T3 tools, omit unused optional parameters instead of passing `""` or `"local"`.';

export const FORK_CROSS_PROJECT_THREAD_ANCHOR =
  '"Subagent", "delegate", and "parallel" never mean one.';

export const FORK_CROSS_PROJECT_THREAD_SENTENCE =
  " Exception: delegating or running parallel work in another local project on this machine uses `t3_project_list` and `t3_thread_launch` with `projectId` (local `delegate_task` only targets this thread's project).";

export const FORK_VISUALS_HARDENING_LINE =
  '- For `html_preview` and `html_render`, pass either `path` or `html` (never both, never `""`), check both `appearance: "dark"` and `"light"` at 728 px, and supply `html_render` with a descriptive `title` and `height` equal to the exact preview `contentHeight`. Keep temporary sources through preview and any retries. Once rendering succeeds, delete the temporary files you created before replying. Preserve user files.';

export const FORK_DEVICE_TOOL_HARDENING_SENTENCE =
  " Start with `device_list` (never `xcrun simctl list`) unless you already have `hostId` and `deviceId` from `device_list`, and call `device_close` when done (omit `shutdown: true` on shared simulators).";

export const FORK_PULL_REQUEST_LINKING_HARDENING_LINE =
  "When `unwatch_pull_request` is not declared directly, load it with `tool_search` or ToolSearch (or invoke it via `tool_call` when `tool_call` is declared). If a repo's origin is a plain SSH mirror without a supported forge API, or a fork targeting a different remote or host than the detected forge, use its forge CLI. The same link rules apply. When a link is required, pass the full PR URL to `link_pull_request` (plus `repository` and `number` on custom hosts).";

const PULL_REQUEST_LINKING_CLOSE = "\n</pull_request_linking>";

export function withForkOrchestrationHardening(
  sections: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return sections.map((section) => {
    if (section.startsWith("## T3 Code orchestration")) {
      return `${section}\n${FORK_ORCHESTRATION_HARDENING_LINE}`;
    }
    if (
      section.includes(FORK_CROSS_PROJECT_THREAD_ANCHOR) &&
      !section.includes(FORK_CROSS_PROJECT_THREAD_SENTENCE)
    ) {
      return section.replace(
        FORK_CROSS_PROJECT_THREAD_ANCHOR,
        `${FORK_CROSS_PROJECT_THREAD_ANCHOR}${FORK_CROSS_PROJECT_THREAD_SENTENCE}`,
      );
    }
    if (section.startsWith("### Visuals and preview")) {
      return `${section}\n${FORK_VISUALS_HARDENING_LINE}`;
    }
    return section;
  });
}

export function withForkDeviceHardening(instructions: string): string {
  return `${instructions}${FORK_DEVICE_TOOL_HARDENING_SENTENCE}`;
}

export function withForkPullRequestLinkingHardening(instructions: string): string {
  if (!instructions.endsWith(PULL_REQUEST_LINKING_CLOSE)) {
    return `${instructions}\n${FORK_PULL_REQUEST_LINKING_HARDENING_LINE}`;
  }
  return `${instructions.slice(0, -PULL_REQUEST_LINKING_CLOSE.length)}\n${FORK_PULL_REQUEST_LINKING_HARDENING_LINE}${PULL_REQUEST_LINKING_CLOSE}`;
}

/** Removes only the fork-owned prompt additions so `AgentContextBudget.test.ts` measures upstream text. */
export function stripForkPromptHardening(text: string): string {
  return text
    .replaceAll(`\n${FORK_ORCHESTRATION_HARDENING_LINE}`, "")
    .replaceAll(FORK_CROSS_PROJECT_THREAD_SENTENCE, "")
    .replaceAll(`\n${FORK_VISUALS_HARDENING_LINE}`, "")
    .replaceAll(FORK_DEVICE_TOOL_HARDENING_SENTENCE, "")
    .replaceAll(`\n${FORK_PULL_REQUEST_LINKING_HARDENING_LINE}`, "");
}
