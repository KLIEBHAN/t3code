import "~/index.css";

import { createElement, useRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ComposerBanner } from "./ComposerBanner";
import { QuickReplySuggestionsCard } from "./QuickReplySuggestionsCard";
import type { QuickReplyOption } from "./quickReplySuggestions";

const OPTIONS: ReadonlyArray<QuickReplyOption> = [
  {
    id: "0:keep strict schemas for api contracts",
    label:
      "Keep strict schemas for API contracts and add a lightweight adapter for flexible UI state",
    prompt:
      "Keep strict schemas for API contracts and add a lightweight adapter for flexible UI state.",
    recommended: true,
  },
  {
    id: "1:skip the adapter for now",
    label: "Skip the adapter for now",
    prompt: "Skip the adapter for now.",
    recommended: false,
  },
];

function renderCard(props: {
  headline?: string | null;
  options?: ReadonlyArray<QuickReplyOption>;
  activePrompt?: string | null;
  loading?: boolean;
  onSendReply?: (text: string) => Promise<void> | void;
  onFillDraft?: (text: string) => void;
  onRefresh?: () => void;
  onDismiss?: () => void;
}) {
  return render(
    createElement(
      SharedTooltipProvider,
      null,
      createElement(
        ComposerBanner.Root,
        null,
        createElement(QuickReplySuggestionsCard, {
          headline: props.headline ?? null,
          options: props.options ?? OPTIONS,
          activePrompt: props.activePrompt ?? null,
          loading: props.loading ?? false,
          onSendReply: props.onSendReply ?? vi.fn(),
          onFillDraft: props.onFillDraft ?? vi.fn(),
          onRefresh: props.onRefresh ?? vi.fn(),
          onDismiss: props.onDismiss ?? vi.fn(),
        }),
      ),
    ),
  );
}

describe("QuickReplySuggestionsCard", () => {
  it("renders nothing when not loading and options are empty", async () => {
    await using screen = await renderCard({ options: [], loading: false });
    expect(screen.container.querySelector("[data-quick-reply-suggestions]")).toBeNull();
  });

  it("renders a single compact loading row while initial suggestions load", async () => {
    const onDismiss = vi.fn();
    await using screen = await renderCard({ options: [], loading: true, onDismiss });
    const row = screen.container.querySelector('[data-quick-reply-suggestions="loading"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("Loading reply suggestions…");
    const dismissButton = screen.container.querySelector(
      'button[aria-label="Dismiss suggested replies"]',
    ) as HTMLButtonElement | null;
    expect(dismissButton).not.toBeNull();
    await act(async () => dismissButton!.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("inserts the full prompt into the composer on single click without an inline preview", async () => {
    const onFillDraft = vi.fn();
    const onSendReply = vi.fn();
    function Harness() {
      const [activePrompt, setActivePrompt] = useState<string | null>(null);
      return createElement(
        SharedTooltipProvider,
        null,
        createElement(
          ComposerBanner.Root,
          null,
          createElement(QuickReplySuggestionsCard, {
            headline: "Which approach should we take?",
            options: OPTIONS,
            activePrompt,
            loading: false,
            onSendReply,
            onFillDraft: (text) => {
              onFillDraft(text);
              setActivePrompt(text);
            },
            onRefresh: vi.fn(),
            onDismiss: vi.fn(),
          }),
        ),
      );
    }
    await using screen = await render(createElement(Harness));
    expect(screen.container.textContent).toContain("Which approach should we take?");
    expect(screen.container.textContent).toContain("Recommended");
    expect(screen.container.querySelector("[data-quick-reply-preview]")).toBeNull();

    const optionButtons = screen.container.querySelectorAll("button[aria-pressed]");
    const firstOption = optionButtons[0] as HTMLButtonElement | undefined;
    const secondOption = optionButtons[1] as HTMLButtonElement | undefined;
    expect(firstOption?.getAttribute("aria-pressed")).toBe("false");
    expect(secondOption?.getAttribute("aria-pressed")).toBe("false");

    await userEvent.click(firstOption!);
    expect(firstOption?.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => {
      expect(onFillDraft).toHaveBeenCalledTimes(1);
    });
    expect(onFillDraft).toHaveBeenCalledWith(OPTIONS[0]!.prompt);
    expect(onSendReply).not.toHaveBeenCalled();
    expect(firstOption?.getAttribute("aria-pressed")).toBe("true");
    expect(secondOption?.getAttribute("aria-pressed")).toBe("false");
    expect(screen.container.querySelector("[data-quick-reply-preview]")).toBeNull();

    await userEvent.click(secondOption!);
    await vi.waitFor(() => {
      expect(onFillDraft).toHaveBeenCalledTimes(2);
    });
    expect(onFillDraft).toHaveBeenLastCalledWith(OPTIONS[1]!.prompt);
    expect(firstOption?.getAttribute("aria-pressed")).toBe("false");
    expect(secondOption?.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps chips stationary for real double-click send even when insertion would grow a bottom-anchored auto-growing editor", async () => {
    const onFillDraft = vi.fn();
    const onSendReply = vi.fn();
    const onOuterSubmit = vi.fn((event: Event) => event.preventDefault());
    const multiLineOption: QuickReplyOption = {
      id: "0:multi-line",
      label:
        "Migrate the legacy environment records lazily on first load, add a regression test for narrow composers, and keep the fallback path intact",
      prompt:
        "Migrate the legacy environment records lazily on first load, add a regression test for narrow composers, and keep the fallback path intact across every remote host.",
      recommended: true,
    };
    const narrowOptions: ReadonlyArray<QuickReplyOption> = [multiLineOption, OPTIONS[1]!];
    function Harness() {
      const [draft, setDraft] = useState("");
      const editorRef = useRef<HTMLDivElement | null>(null);
      return createElement(
        SharedTooltipProvider,
        null,
        createElement(
          "div",
          { style: { position: "fixed", insetInline: 0, bottom: 0, width: "320px" } },
          createElement(
            "form",
            { onSubmit: onOuterSubmit },
            createElement(
              ComposerBanner.Root,
              null,
              createElement(QuickReplySuggestionsCard, {
                headline: "Pick an option?",
                options: narrowOptions,
                activePrompt: draft || null,
                loading: false,
                onSendReply: (text) => {
                  onSendReply(text);
                  setDraft("");
                },
                onFillDraft: (text) => {
                  onFillDraft(text);
                  setDraft(text);
                  editorRef.current?.focus();
                },
                onRefresh: vi.fn(),
                onDismiss: vi.fn(),
              }),
            ),
            // Mirrors ComposerPromptEditorTiptap: starts at 2lh and grows upward as multi-line text fills it.
            createElement(
              "div",
              {
                ref: editorRef,
                tabIndex: 0,
                className: "min-h-[calc(2lh+8px)] whitespace-pre-wrap break-words p-1 text-sm",
              },
              draft,
            ),
          ),
        ),
      );
    }
    await using screen = await render(createElement(Harness));
    expect(screen.container.querySelectorAll("form")).toHaveLength(1);
    const firstOption = screen.container.querySelectorAll("button[aria-pressed]")[0] as
      | HTMLButtonElement
      | undefined;
    expect(firstOption).toBeDefined();
    const beforeRect = firstOption!.getBoundingClientRect();

    await userEvent.dblClick(firstOption!);
    expect(onOuterSubmit).not.toHaveBeenCalled();
    expect(onSendReply).toHaveBeenCalledTimes(1);
    expect(onSendReply).toHaveBeenCalledWith(multiLineOption.prompt);
    expect(onFillDraft).not.toHaveBeenCalled();
    const afterRect = firstOption!.getBoundingClientRect();
    expect(Math.abs(afterRect.top - beforeRect.top)).toBeLessThanOrEqual(1);
  });

  it("dismisses on Escape", async () => {
    const onDismiss = vi.fn();
    await using screen = await renderCard({ onDismiss, activePrompt: OPTIONS[0]!.prompt });
    const card = screen.container.querySelector('[data-quick-reply-suggestions="composer"]')!;

    await act(async () => {
      card.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("shows the full untruncated prompt and insert/send hint in a tooltip on hover", async () => {
    function Harness() {
      const [options] = useState(OPTIONS);
      return createElement(
        SharedTooltipProvider,
        null,
        createElement(
          ComposerBanner.Root,
          null,
          createElement(QuickReplySuggestionsCard, {
            headline: null,
            options,
            loading: false,
            onSendReply: vi.fn(),
            onFillDraft: vi.fn(),
            onRefresh: vi.fn(),
            onDismiss: vi.fn(),
          }),
        ),
      );
    }
    await using screen = await render(createElement(Harness));
    const firstOption = screen.container.querySelectorAll("button[aria-pressed]")[0] as
      | HTMLButtonElement
      | undefined;
    expect(firstOption).toBeDefined();
    await userEvent.hover(firstOption!);
    await vi.waitFor(() => {
      const popup = document.querySelector('[data-slot="tooltip-popup"]');
      expect(popup?.textContent).toContain(OPTIONS[0]!.prompt);
      expect(popup?.textContent).toContain("Click to insert · Double-click to send");
    });
  });

  it("renders full labels when wide enough and clips headline and pills with CSS ellipsis when narrow", async () => {
    const container = document.createElement("div");
    container.style.width = "760px";
    const longHeadline =
      "Should we migrate every legacy workspace environment record synchronously during startup before opening the socket or lazily on first thread load across all hosts?";
    await using screen = await render(
      createElement(
        SharedTooltipProvider,
        null,
        createElement(
          ComposerBanner.Root,
          null,
          createElement(QuickReplySuggestionsCard, {
            headline: longHeadline,
            options: OPTIONS,
            loading: false,
            onSendReply: vi.fn(),
            onFillDraft: vi.fn(),
            onRefresh: vi.fn(),
            onDismiss: vi.fn(),
          }),
        ),
      ),
      { container },
    );

    const firstOption = screen.container.querySelectorAll("button[aria-pressed]")[0] as
      | HTMLButtonElement
      | undefined;
    expect(firstOption).toBeDefined();
    const labelSpan = firstOption!.querySelector("span") as HTMLSpanElement | null;
    const badgeSpan = firstOption!.querySelectorAll("span")[1] as HTMLSpanElement | undefined;
    const headlineSpan = screen.container.querySelector(
      '[data-slot="composer-banner-content"] span',
    ) as HTMLSpanElement | null;
    expect(labelSpan).not.toBeNull();
    expect(badgeSpan?.textContent).toBe("Recommended");
    expect(headlineSpan?.textContent).toBe(longHeadline);

    // Wide composer: the 90-char pill fits on a single line without clipping.
    expect(labelSpan!.scrollWidth).toBeLessThanOrEqual(labelSpan!.clientWidth + 1);
    expect(firstOption!.getBoundingClientRect().right).toBeLessThanOrEqual(
      container.getBoundingClientRect().right + 1,
    );

    // Narrow composer: CSS truncates both headline and pill inside the container while keeping Recommended visible.
    container.style.width = "280px";
    const narrowRight = container.getBoundingClientRect().right + 1;
    expect(firstOption!.getBoundingClientRect().right).toBeLessThanOrEqual(narrowRight);
    expect(badgeSpan!.getBoundingClientRect().right).toBeLessThanOrEqual(
      firstOption!.getBoundingClientRect().right + 1,
    );
    expect(labelSpan!.scrollWidth).toBeGreaterThan(labelSpan!.clientWidth);
    expect(getComputedStyle(labelSpan!).textOverflow).toBe("ellipsis");
    expect(headlineSpan!.getBoundingClientRect().right).toBeLessThanOrEqual(narrowRight);
    expect(headlineSpan!.scrollWidth).toBeGreaterThan(headlineSpan!.clientWidth);
    expect(getComputedStyle(headlineSpan!).textOverflow).toBe("ellipsis");
  });

  it("stretches buttons to full width when only one fits per row and keeps short chips inline", async () => {
    const longOptions: ReadonlyArray<QuickReplyOption> = [
      {
        id: "0:long-1",
        label: "Halte das Hover-Dimming beim Wechsel ins Quick-Reply-Callout stabil",
        prompt: "Halte das Hover-Dimming beim Wechsel ins Quick-Reply-Callout stabil.",
        recommended: true,
      },
      {
        id: "1:long-2",
        label: "Hebe beim Hover zugehörige Verbindungslinien hervor und dimme andere ab",
        prompt: "Hebe beim Hover zugehörige Verbindungslinien hervor und dimme andere ab.",
        recommended: false,
      },
      {
        id: "2:long-3",
        label: "Verbessere dichte Star Systems mit einem Stack für ältere Threads",
        prompt: "Verbessere dichte Star Systems mit einem Stack für ältere Threads.",
        recommended: false,
      },
    ];
    const shortOptions: ReadonlyArray<QuickReplyOption> = [
      { id: "0:yes", label: "Yes", prompt: "Yes", recommended: true },
      { id: "1:no", label: "No", prompt: "No", recommended: false },
      { id: "2:later", label: "Later", prompt: "Later", recommended: false },
    ];
    const container = document.createElement("div");
    container.style.width = "640px";
    const renderWith = (options: ReadonlyArray<QuickReplyOption>) =>
      createElement(
        SharedTooltipProvider,
        null,
        createElement(
          ComposerBanner.Root,
          null,
          createElement(QuickReplySuggestionsCard, {
            headline: null,
            options,
            loading: false,
            onSendReply: vi.fn(),
            onFillDraft: vi.fn(),
            onRefresh: vi.fn(),
            onDismiss: vi.fn(),
          }),
        ),
      );
    await using screen = await render(renderWith(longOptions), { container });

    const group = screen.container.querySelector('[role="group"]') as HTMLDivElement | null;
    expect(group).not.toBeNull();
    await vi.waitFor(() => {
      expect(group!.getAttribute("data-quick-reply-layout")).toBe("single-column");
    });
    const groupWidth = group!.getBoundingClientRect().width;
    const longButtons = [
      ...screen.container.querySelectorAll("button[data-quick-reply-option]"),
    ] as HTMLButtonElement[];
    expect(longButtons).toHaveLength(3);
    for (const button of longButtons) {
      expect(Math.abs(button.getBoundingClientRect().width - groupWidth)).toBeLessThanOrEqual(2);
    }

    // Switching to short chips that fit on one row keeps them compact side-by-side.
    await screen.rerender(renderWith(shortOptions));
    await vi.waitFor(() => {
      expect(group!.getAttribute("data-quick-reply-layout")).toBe("wrap");
    });
    const shortButtons = [
      ...screen.container.querySelectorAll("button[data-quick-reply-option]"),
    ] as HTMLButtonElement[];
    expect(shortButtons[0]!.getBoundingClientRect().width).toBeLessThan(groupWidth - 100);
    expect(
      Math.abs(
        shortButtons[0]!.getBoundingClientRect().top - shortButtons[1]!.getBoundingClientRect().top,
      ),
    ).toBeLessThanOrEqual(2);
  });

  it("triggers onRefresh when the refresh button is clicked", async () => {
    const onRefresh = vi.fn();
    await using screen = await renderCard({ onRefresh });
    const refreshButton = screen.container.querySelector(
      'button[aria-label="Refresh suggested replies"]',
    ) as HTMLButtonElement | null;
    expect(refreshButton).not.toBeNull();
    await act(async () => refreshButton!.click());
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
