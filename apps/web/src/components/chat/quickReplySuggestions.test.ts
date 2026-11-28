import { describe, expect, it } from "vite-plus/test";

import { extractAssistantPromptHeadline, formatQuickReplyOptions } from "./quickReplySuggestions";

describe("extractAssistantPromptHeadline", () => {
  it("returns null for empty or missing input", () => {
    expect(extractAssistantPromptHeadline(null)).toBeNull();
    expect(extractAssistantPromptHeadline(undefined)).toBeNull();
    expect(extractAssistantPromptHeadline("   \n\t  ")).toBeNull();
  });

  it("extracts a closing question from the final paragraph", () => {
    const message = [
      "I updated the fixture schema and all unit tests pass.",
      "",
      "Should this fixture prefer strict schemas or UI flexibility?",
    ].join("\n");
    expect(extractAssistantPromptHeadline(message)).toBe(
      "Should this fixture prefer strict schemas or UI flexibility?",
    );
  });

  it("extracts the last question sentence when preceded by statements on the same line", () => {
    const message = "Alles läuft lokal auf Port 5173. Soll der lokale Dev-Server weiterlaufen?";
    expect(extractAssistantPromptHeadline(message)).toBe(
      "Soll der lokale Dev-Server weiterlaufen?",
    );
  });

  it("finds a closing question that appears right above a numbered options list", () => {
    const message = [
      "Wie möchtest du weitermachen?",
      "1. Direkt auf main mergen",
      "2. Erst einen PR anlegen",
    ].join("\n");
    expect(extractAssistantPromptHeadline(message)).toBe("Wie möchtest du weitermachen?");
  });

  it("strips inline markdown formatting from the extracted question", () => {
    const message =
      "Should I keep **`strictMode`** enabled in [config.ts](https://example.com/file?id=1)?";
    expect(extractAssistantPromptHeadline(message)).toBe(
      "Should I keep strictMode enabled in config.ts?",
    );
    expect(extractAssistantPromptHeadline("Should I use “https://example.com?”")).toBe(
      "Should I use “https://example.com?”",
    );
    expect(
      extractAssistantPromptHeadline("Should I open https://example.com/file.?tab=diff or wait?"),
    ).toBe("Should I open https://example.com/file.?tab=diff or wait?");
  });

  it("ignores question marks inside fenced code blocks and URL query strings", () => {
    const message = [
      "Updated the interface:",
      "```ts",
      "interface Config { enabled?: boolean; }",
      "```",
      "Preview available at https://example.com/view?tab=diff",
    ].join("\n");
    expect(extractAssistantPromptHeadline(message)).toBeNull();
  });

  it("falls back to a short options intro line ending with a colon when no question exists", () => {
    const message = [
      "Build finished.",
      "Choose how you want to proceed:",
      "1. Deploy to staging",
      "2. Run the browser suite first",
    ].join("\n");
    expect(extractAssistantPromptHeadline(message)).toBe("Choose how you want to proceed:");
  });

  it("returns null for plain statements with no question or options intro", () => {
    expect(
      extractAssistantPromptHeadline("Done. All 12 tests passed with zero lint warnings."),
    ).toBeNull();
  });

  it("preserves long closing questions and options intro lines without a character cap", () => {
    const longQuestion =
      "Should we migrate every legacy workspace environment record synchronously during startup before opening the socket or lazily on first thread load across all hosts?";
    expect(longQuestion.length).toBeGreaterThan(140);
    expect(extractAssistantPromptHeadline(longQuestion)).toBe(longQuestion);

    const longIntro =
      "I checked both the client renderer and the completion formatter and found two clean ways to handle long labels depending on how much space the composer has:";
    expect(longIntro.length).toBeGreaterThan(140);
    expect(
      extractAssistantPromptHeadline(
        [longIntro, "1. Keep one line", "2. Wrap to two lines"].join("\n"),
      ),
    ).toBe(longIntro);
  });
});

describe("formatQuickReplyOptions", () => {
  it("deduplicates case-insensitively and ignores blank entries", () => {
    const options = formatQuickReplyOptions([
      "  ",
      "Yes, keep strict schemas.",
      "yes, keep strict schemas",
      "Prefer UI flexibility instead.",
    ]);
    expect(options).toHaveLength(2);
    expect(options[0]?.prompt).toBe("Yes, keep strict schemas.");
    expect(options[0]?.label).toBe("Yes, keep strict schemas");
    expect(options[0]?.recommended).toBe(true);
    expect(options[1]?.prompt).toBe("Prefer UI flexibility instead.");
    expect(options[1]?.label).toBe("Prefer UI flexibility instead");
    expect(options[1]?.recommended).toBe(false);
  });

  it("caps results at 3 options", () => {
    const options = formatQuickReplyOptions([
      "Option one",
      "Option two",
      "Option three",
      "Option four",
    ]);
    expect(options).toHaveLength(3);
    expect(options.map((option) => option.prompt)).toEqual([
      "Option one",
      "Option two",
      "Option three",
    ]);
  });

  it("does not mark recommended when only a single option exists", () => {
    const options = formatQuickReplyOptions(["Sounds good, go ahead."]);
    expect(options).toHaveLength(1);
    expect(options[0]?.recommended).toBe(false);
    expect(options[0]?.label).toBe("Sounds good, go ahead");
  });

  it("keeps full single-line pill labels intact so CSS handles overflow dynamically", () => {
    const longPrompt =
      "Keep strict schemas for API contracts and add a lightweight adapter for flexible UI state.";
    const options = formatQuickReplyOptions([longPrompt, "Skip the adapter for now."]);
    expect(options[0]?.prompt).toBe(longPrompt);
    expect(options[0]?.label).toBe(
      "Keep strict schemas for API contracts and add a lightweight adapter for flexible UI state",
    );
  });

  it("generates unique ids for each option", () => {
    const options = formatQuickReplyOptions(["Merge now", "Open PR first", "Run tests again"]);
    const ids = new Set(options.map((option) => option.id));
    expect(ids.size).toBe(3);
  });
});
