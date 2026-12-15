// Fork: unit tests for mobile composer suggestion helpers.
import { type ProviderInstanceId, type RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  composerSuggestionRemainder,
  draftCompletionContext,
  extractAssistantPromptHeadline,
  formatQuickReplyOptions,
  formatSuggestionPreview,
  latestExchange,
  nextComposerSuggestionWord,
  offeredPromptSuggestion,
  quickReplyExchangeKey,
  resolveDraftCompletionModel,
  runQuickReplySend,
} from "./composerSuggestions";

describe("composerSuggestionRemainder", () => {
  it("returns the full suggestion when the draft is empty", () => {
    expect(composerSuggestionRemainder("", "Run the tests")).toBe("Run the tests");
  });

  it("returns the suffix while the draft prefixes the suggestion", () => {
    expect(composerSuggestionRemainder("Run ", "Run the tests")).toBe("the tests");
    expect(composerSuggestionRemainder("Run th", "Run the tests")).toBe("e tests");
  });

  it("returns null when the draft equals or diverges from the suggestion", () => {
    expect(composerSuggestionRemainder("Run the tests", "Run the tests")).toBeNull();
    expect(composerSuggestionRemainder("Fix", "Run the tests")).toBeNull();
    expect(composerSuggestionRemainder("Run", null)).toBeNull();
  });
});

describe("nextComposerSuggestionWord", () => {
  it("takes leading whitespace together with the next word", () => {
    expect(nextComposerSuggestionWord(" the unit tests")).toBe(" the");
    expect(nextComposerSuggestionWord("e tests")).toBe("e");
    expect(nextComposerSuggestionWord("tests")).toBe("tests");
  });
});

describe("formatSuggestionPreview", () => {
  it("keeps an unfinished word prefix muted for mid-word completions", () => {
    expect(formatSuggestionPreview("Fix the te", "Fix the tests in auth.ts")).toEqual({
      prefix: "te",
      remainder: "sts in auth.ts",
    });
  });

  it("shows only the new words after a space boundary", () => {
    expect(formatSuggestionPreview("Fix ", "Fix the tests")).toEqual({
      prefix: "",
      remainder: "the tests",
    });
    expect(formatSuggestionPreview("Fix", "Fix the tests")).toEqual({
      prefix: "",
      remainder: "the tests",
    });
  });

  it("returns null for whitespace-only remainders", () => {
    expect(formatSuggestionPreview("Fix", "Fix   ")).toBeNull();
    expect(formatSuggestionPreview("", "   ")).toBeNull();
  });
});

describe("resolveDraftCompletionModel", () => {
  const instance = "pi" as ProviderInstanceId;

  it("prefers the configured Labs model over the thread model", () => {
    expect(
      resolveDraftCompletionModel({
        serverSettings: {
          draftCompletionInstanceId: "pi-fast",
          draftCompletionModel: "cpa/cpa-small",
        },
        selectedProviderDriver: "pi",
        selectedModelSelection: { instanceId: instance, model: "cpa/cpa-pro" },
      }),
    ).toEqual({ instanceId: "pi-fast", model: "cpa/cpa-small" });
  });

  it("falls back to the thread's Pi model and otherwise leaves the choice to the server", () => {
    expect(
      resolveDraftCompletionModel({
        serverSettings: { draftCompletionInstanceId: "", draftCompletionModel: "" },
        selectedProviderDriver: "pi",
        selectedModelSelection: { instanceId: instance, model: "cpa/cpa-worker-plus" },
      }),
    ).toEqual({ instanceId: "pi", model: "cpa/cpa-worker-plus" });

    expect(
      resolveDraftCompletionModel({
        serverSettings: null,
        selectedProviderDriver: "codex",
        selectedModelSelection: { instanceId: instance, model: "gpt-5" },
      }),
    ).toBeUndefined();
  });
});

describe("latestExchange and draftCompletionContext", () => {
  it("extracts the latest finished run and keeps only final answers among earlier turns", () => {
    const exchange = latestExchange([
      { role: "user", text: "First question", runId: "r1", streaming: false },
      { role: "assistant", text: "Narration", runId: "r1", streaming: false },
      { role: "assistant", text: "First answer", runId: "r1", streaming: false },
      { role: "user", text: "Second question", runId: "r2", streaming: false },
      { role: "assistant", text: "Second answer", runId: "r2", streaming: false },
      { role: "assistant", text: "Streaming...", runId: "r3", streaming: true },
    ]);
    expect(draftCompletionContext(exchange)).toEqual({
      lastUser: "Second question",
      lastAssistant: "Second answer",
      recent: [
        { role: "user", text: "First question" },
        { role: "assistant", text: "First answer" },
      ],
    });
  });

  it("omits lastUser when the latest run had no user message", () => {
    const exchange = latestExchange([
      { role: "user", text: "Old question", runId: "r1", streaming: false },
      { role: "assistant", text: "Old answer", runId: "r1", streaming: false },
      { role: "assistant", text: "Scheduled summary", runId: "r2", streaming: false },
    ]);
    expect(draftCompletionContext(exchange)).toEqual({
      lastAssistant: "Scheduled summary",
      recent: [
        { role: "user", text: "Old question" },
        { role: "assistant", text: "Old answer" },
      ],
    });
  });
});

describe("offeredPromptSuggestion", () => {
  it("offers the suggestion only when its run is the latest completed run", () => {
    const runId = "run-2" as RunId;
    const suggestion = { runId, text: "Push and open a PR" };
    expect(
      offeredPromptSuggestion(
        suggestion,
        {
          runId,
          status: "completed",
          startedAt: "2026-11-20T10:00:00Z",
        },
        [],
      ),
    ).toEqual(suggestion);
    expect(
      offeredPromptSuggestion(
        suggestion,
        {
          runId: "run-3" as RunId,
          status: "running",
          startedAt: "2026-11-20T10:02:00Z",
        },
        [],
      ),
    ).toBeNull();
  });
});

describe("quickReplyExchangeKey", () => {
  it("returns null until a non-streaming assistant reply exists and tracks run changes", () => {
    expect(quickReplyExchangeKey([], latestExchange([]))).toBeNull();
    const streaming = [
      { role: "assistant" as const, text: "Working...", runId: "r1", streaming: true },
    ];
    expect(quickReplyExchangeKey(streaming, latestExchange(streaming))).toBeNull();

    const first = [
      { role: "user" as const, text: "Run tests", runId: "r1", streaming: false },
      { role: "assistant" as const, text: "All green. Ship it?", runId: "r1", streaming: false },
    ];
    const second = [
      ...first,
      { role: "user" as const, text: "Check again", runId: "r2", streaming: false },
      { role: "assistant" as const, text: "All green. Ship it?", runId: "r2", streaming: false },
    ];
    const firstKey = quickReplyExchangeKey(first, latestExchange(first), "r1" as RunId);
    const secondKey = quickReplyExchangeKey(second, latestExchange(second), "r2" as RunId);
    expect(firstKey).not.toBeNull();
    expect(secondKey).not.toBeNull();
    expect(firstKey).not.toBe(secondKey);
    // Rejects stale earlier-run assistant messages when a newer settled run has not projected its reply yet.
    expect(quickReplyExchangeKey(first, latestExchange(first), "r2" as RunId)).toBeNull();
  });
});

describe("extractAssistantPromptHeadline", () => {
  it("extracts closing questions, strips inline markdown, and ignores code/URL question marks", () => {
    expect(extractAssistantPromptHeadline(null)).toBeNull();
    expect(
      extractAssistantPromptHeadline(
        "Checks passed. Should I merge **`PR #56`** from [repo](https://example.com/pr?id=56)?",
      ),
    ).toBe("Should I merge PR #56 from repo?");
    expect(extractAssistantPromptHeadline("Should I use “https://example.com?”")).toBe(
      "Should I use “https://example.com?”",
    );
    expect(
      extractAssistantPromptHeadline("Should I open https://example.com/file.?tab=diff or wait?"),
    ).toBe("Should I open https://example.com/file.?tab=diff or wait?");
    expect(
      extractAssistantPromptHeadline(
        [
          "```ts",
          "type Option = { enabled?: boolean };",
          "```",
          "See https://example.com/?tab=1",
        ].join("\n"),
      ),
    ).toBeNull();
    expect(
      extractAssistantPromptHeadline(
        ["Done.", "Choose next step:", "1. Merge now", "2. Run simulator first"].join("\n"),
      ),
    ).toBe("Choose next step:");
  });
});

describe("formatQuickReplyOptions", () => {
  it("deduplicates, caps at 3, marks index 0 recommended only when >= 2, and preserves full single-line labels", () => {
    const longPrompt =
      "Ermögliche das Anlegen neuer Seiten direkt im aktiven Bereich mit automatischer Verlinkung.";
    const options = formatQuickReplyOptions([
      "  ",
      longPrompt,
      longPrompt.toLowerCase().replace(/\.$/, ""),
      "Commit and push changes.",
      "Run the iOS simulator next",
      "Fourth option dropped",
    ]);
    expect(options).toHaveLength(3);
    expect(options[0]).toMatchObject({
      prompt: longPrompt,
      label:
        "Ermögliche das Anlegen neuer Seiten direkt im aktiven Bereich mit automatischer Verlinkung",
      recommended: true,
    });
    expect(options[1]?.recommended).toBe(false);
    expect(options[2]?.prompt).toBe("Run the iOS simulator next");

    const single = formatQuickReplyOptions(["Sounds good."]);
    expect(single).toHaveLength(1);
    expect(single[0]?.recommended).toBe(false);
  });
});

describe("runQuickReplySend", () => {
  it("flushes native input under lock first, applies the prompt, and dispatches without a second flush", async () => {
    const events: string[] = [];
    const inFlight = new Set<string>();
    const sent = await runQuickReplySend({
      prompt: "Ship it now.",
      threadKey: "env-1:thread-1",
      inFlightThreadIds: inFlight,
      flushNativeInput: async () => {
        expect(inFlight.has("env-1:thread-1")).toBe(true);
        events.push("flush");
        return true;
      },
      canStillSendEmptyDraft: () => {
        events.push("recheck");
        return true;
      },
      applyPrompt: (prompt) => {
        events.push(`apply:${prompt}`);
      },
      dispatchWithoutFlush: async () => {
        expect(inFlight.has("env-1:thread-1")).toBe(false);
        events.push("dispatch-skip-flush");
      },
    });
    expect(sent).toBe(true);
    expect(events).toEqual(["flush", "recheck", "apply:Ship it now.", "dispatch-skip-flush"]);
  });

  it("leaves the draft untouched and releases the lock when native input cannot be flushed", async () => {
    const inFlight = new Set<string>();
    const sent = await runQuickReplySend({
      prompt: "Ship it now.",
      threadKey: "env-1:thread-1",
      inFlightThreadIds: inFlight,
      flushNativeInput: async () => false,
      canStillSendEmptyDraft: () => true,
      applyPrompt: () => expect.fail("replaced the draft"),
      dispatchWithoutFlush: async () => expect.fail("dispatched an unflushed draft"),
    });
    expect(sent).toBe(false);
    expect(inFlight.size).toBe(0);
  });

  it("aborts and releases the lock if native flush delivers uncommitted typed text or fails", async () => {
    const inFlight = new Set<string>();
    let liveDraft = "";
    let applied = false;
    let dispatched = false;

    const abortedByEdit = await runQuickReplySend({
      prompt: "Ship it now.",
      threadKey: "env-1:thread-1",
      inFlightThreadIds: inFlight,
      flushNativeInput: async () => {
        liveDraft = "Wait, hold on";
        return true;
      },
      canStillSendEmptyDraft: () => liveDraft.trim().length === 0,
      applyPrompt: () => {
        applied = true;
      },
      dispatchWithoutFlush: async () => {
        dispatched = true;
      },
    });
    expect(abortedByEdit).toBe(false);
    expect(applied).toBe(false);
    expect(dispatched).toBe(false);
    expect(inFlight.has("env-1:thread-1")).toBe(false);

    const abortedByError = await runQuickReplySend({
      prompt: "Ship it now.",
      threadKey: "env-1:thread-1",
      inFlightThreadIds: inFlight,
      flushNativeInput: async () => {
        throw new Error("native bridge unavailable");
      },
      canStillSendEmptyDraft: () => true,
      applyPrompt: () => {
        applied = true;
      },
      dispatchWithoutFlush: async () => {
        dispatched = true;
      },
    });
    expect(abortedByError).toBe(false);
    expect(applied).toBe(false);
    expect(dispatched).toBe(false);
    expect(inFlight.has("env-1:thread-1")).toBe(false);
  });
});
