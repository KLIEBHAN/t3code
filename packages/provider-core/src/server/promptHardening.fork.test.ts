import { assert, describe, it } from "@effect/vitest";

import {
  stripT3PromptInstructions,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  t3CodeOrchestrationSections,
} from "./orchestrationInstructions.ts";
import {
  FORK_CROSS_PROJECT_THREAD_ANCHOR,
  FORK_CROSS_PROJECT_THREAD_SENTENCE,
  FORK_DEVICE_TOOL_HARDENING_SENTENCE,
  FORK_ORCHESTRATION_HARDENING_LINE,
  FORK_PULL_REQUEST_LINKING_HARDENING_LINE,
  FORK_VISUALS_HARDENING_LINE,
  stripForkPromptHardening,
} from "./promptHardening.fork.ts";
import {
  buildRuntimeInstructions,
  PULL_REQUEST_LINKING_INSTRUCTIONS,
} from "./runtimeInstructions.ts";

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

describe("fork prompt hardening", () => {
  it("appends orchestration, visuals, device, and PR linking guardrails cleanly", () => {
    const sections = t3CodeOrchestrationSections(true, { themeRouting: true, widgetRouting: true });
    assert.include(sections[0]!, FORK_ORCHESTRATION_HARDENING_LINE);
    assert.include(
      sections[1]!,
      `${FORK_CROSS_PROJECT_THREAD_ANCHOR}${FORK_CROSS_PROJECT_THREAD_SENTENCE}`,
    );
    assert.include(sections.at(-1)!, FORK_VISUALS_HARDENING_LINE);
    assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, FORK_DEVICE_TOOL_HARDENING_SENTENCE);
    assert.include(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
      FORK_DEVICE_TOOL_HARDENING_SENTENCE,
    );
    assert.include(PULL_REQUEST_LINKING_INSTRUCTIONS, FORK_PULL_REQUEST_LINKING_HARDENING_LINE);
    assert.isTrue(PULL_REQUEST_LINKING_INSTRUCTIONS.endsWith("\n</pull_request_linking>"));
  });

  it("keeps every orchestration section and runtime block well below Codex's 4,000-byte limit", () => {
    for (const section of t3CodeOrchestrationSections(true, {
      themeRouting: true,
      widgetRouting: true,
    })) {
      assert.isBelow(utf8Bytes(section), 4_000);
    }
    assert.isBelow(utf8Bytes(buildRuntimeInstructions({ harness: "Codex" })), 4_000);
    assert.isBelow(utf8Bytes(T3_CODE_DEVICE_TOOL_INSTRUCTIONS), 4_000);
  });

  it("strips cleanly for budget comparison and preserves prompt unwrapping", () => {
    const combined = [
      ...t3CodeOrchestrationSections(true),
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
      PULL_REQUEST_LINKING_INSTRUCTIONS,
    ].join("\n\n");
    const stripped = stripForkPromptHardening(combined);
    assert.notInclude(stripped, FORK_ORCHESTRATION_HARDENING_LINE);
    assert.notInclude(stripped, FORK_CROSS_PROJECT_THREAD_SENTENCE);
    assert.notInclude(stripped, FORK_VISUALS_HARDENING_LINE);
    assert.notInclude(stripped, FORK_DEVICE_TOOL_HARDENING_SENTENCE);
    assert.notInclude(stripped, FORK_PULL_REQUEST_LINKING_HARDENING_LINE);
    assert.equal(stripForkPromptHardening(stripped), stripped);

    const runtime = buildRuntimeInstructions({ harness: "acpRegistry", agentFeedback: "auto" });
    assert.equal(stripT3PromptInstructions(`Continue.\n${runtime}`), "Continue.");
  });
});
