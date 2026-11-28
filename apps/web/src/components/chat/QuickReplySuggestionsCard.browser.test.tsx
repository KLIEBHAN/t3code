import "~/index.css";

import { createElement, useRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";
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

// Mirrors the component's pointer single-click insert delay.
const SINGLE_CLICK_INSERT_DELAY_MS = 220;

function optionButtons(container: HTMLElement): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>("button[data-quick-reply-option]")];
}

function sendButtons(container: HTMLElement): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>("button[data-quick-reply-send]")];
}

function optionAt(point: { x: number; y: number }): HTMLButtonElement | null {
  return (
    document
      .elementFromPoint(point.x, point.y)
      ?.closest<HTMLButtonElement>("button[data-quick-reply-option]") ?? null
  );
}

function dispatchClick(target: HTMLElement, point: { x: number; y: number }, detail: number) {
  target.dispatchEvent(
    new MouseEvent("click", { bubbles: true, detail, clientX: point.x, clientY: point.y }),
  );
}

// Chromium's order for an OS-paired second click: click with detail 2, then dblclick.
function dispatchDoubleClick(target: HTMLElement, point: { x: number; y: number }) {
  dispatchClick(target, point, 2);
  target.dispatchEvent(
    new MouseEvent("dblclick", { bubbles: true, detail: 2, clientX: point.x, clientY: point.y }),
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

    const buttons = optionButtons(screen.container);
    const firstOption = buttons[0];
    const secondOption = buttons[1];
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

  it("sends immediately when the trailing send button is clicked, canceling any pending insert without submitting an outer form", async () => {
    const onFillDraft = vi.fn();
    const onSendReply = vi.fn();
    const onOuterSubmit = vi.fn((event: Event) => event.preventDefault());
    await using screen = await render(
      createElement(
        SharedTooltipProvider,
        null,
        createElement(
          "form",
          { onSubmit: onOuterSubmit },
          createElement(
            ComposerBanner.Root,
            null,
            createElement(QuickReplySuggestionsCard, {
              headline: "Pick an option?",
              options: OPTIONS,
              loading: false,
              onSendReply,
              onFillDraft,
              onRefresh: vi.fn(),
              onDismiss: vi.fn(),
            }),
          ),
        ),
      ),
    );
    using _timers = fakeTimers();
    const [firstOption] = optionButtons(screen.container);
    const [, secondSend] = sendButtons(screen.container);
    expect(secondSend).toBeDefined();

    // Start a pending single-click insert on row 0, then click row 1's direct send button before 220ms.
    await act(async () => {
      dispatchClick(firstOption!, { x: 40, y: 40 }, 1);
      secondSend!.click();
      vi.advanceTimersByTime(SINGLE_CLICK_INSERT_DELAY_MS + 50);
    });

    expect(onOuterSubmit).not.toHaveBeenCalled();
    expect(onFillDraft).not.toHaveBeenCalled();
    expect(onSendReply).toHaveBeenCalledTimes(1);
    expect(onSendReply).toHaveBeenCalledWith(OPTIONS[1]!.prompt);
  });

  it("keeps rows stationary for real double-click send even when insertion would grow a bottom-anchored auto-growing editor", async () => {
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
    const firstOption = optionButtons(screen.container)[0];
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

  it.each([
    { pairing: "the OS does not pair the clicks", pairedByOs: false },
    { pairing: "the OS pairs them into a dblclick", pairedByOs: true },
  ])(
    "sends the inserted option when a slow second click lands on a sibling that shifted under the pointer and $pairing",
    async ({ pairedByOs }) => {
      const onFillDraft = vi.fn();
      const onSendReply = vi.fn();
      const multiLineOption: QuickReplyOption = {
        id: "0:multi-line",
        label: "First long option that grows the editor by about one row height",
        prompt:
          "First long option that wraps across four lines in a narrow composer so inserting it shifts option two directly under the pointer.",
        recommended: true,
      };
      const options: ReadonlyArray<QuickReplyOption> = [
        multiLineOption,
        OPTIONS[1]!,
        {
          id: "2:third",
          label: "Third option below",
          prompt: "Third option below.",
          recommended: false,
        },
      ];
      function Harness() {
        const [draft, setDraft] = useState("");
        return createElement(
          SharedTooltipProvider,
          null,
          createElement(
            "div",
            { style: { position: "fixed", insetInline: 0, bottom: 0, width: "320px" } },
            createElement(
              ComposerBanner.Root,
              null,
              createElement(QuickReplySuggestionsCard, {
                headline: "Pick an option?",
                options,
                activePrompt: draft || null,
                loading: false,
                onSendReply,
                onFillDraft: (text) => {
                  onFillDraft(text);
                  setDraft(text);
                },
                onRefresh: vi.fn(),
                onDismiss: vi.fn(),
              }),
            ),
            createElement(
              "div",
              { className: "min-h-[calc(2lh+8px)] whitespace-pre-wrap break-words p-1 text-sm" },
              draft,
            ),
          ),
        );
      }
      await using screen = await render(createElement(Harness));
      using _timers = fakeTimers();
      const first = optionButtons(screen.container)[0]!;
      const rect = first.getBoundingClientRect();
      const point = {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
      };

      await act(async () => {
        dispatchClick(first, point, 1);
        vi.advanceTimersByTime(SINGLE_CLICK_INSERT_DELAY_MS);
      });
      expect(onFillDraft).toHaveBeenCalledWith(multiLineOption.prompt);
      const shiftedSibling = optionAt(point);
      expect(shiftedSibling).not.toBeNull();
      expect(shiftedSibling).not.toBe(first);

      await act(async () => {
        if (pairedByOs) dispatchDoubleClick(shiftedSibling!, point);
        else dispatchClick(shiftedSibling!, point, 1);
        vi.advanceTimersByTime(SINGLE_CLICK_INSERT_DELAY_MS);
      });
      expect(onSendReply).toHaveBeenCalledTimes(1);
      expect(onSendReply).toHaveBeenCalledWith(multiLineOption.prompt);
      expect(onFillDraft).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { timing: "before the first insert", firstInserted: false, pairedByOs: false },
    { timing: "before the first insert", firstInserted: false, pairedByOs: true },
    { timing: "after the first insert", firstInserted: true, pairedByOs: false },
    { timing: "after the first insert", firstInserted: true, pairedByOs: true },
  ])(
    "inserts the second of two stationary neighbours clicked within 8px $timing (OS-paired: $pairedByOs)",
    async ({ firstInserted, pairedByOs }) => {
      const onFillDraft = vi.fn();
      const onSendReply = vi.fn();
      const container = document.createElement("div");
      container.style.width = "320px";
      await using screen = await render(
        createElement(
          SharedTooltipProvider,
          null,
          createElement(
            ComposerBanner.Root,
            null,
            createElement(QuickReplySuggestionsCard, {
              headline: "Pick an option?",
              options: OPTIONS,
              loading: false,
              onSendReply,
              onFillDraft,
              onRefresh: vi.fn(),
              onDismiss: vi.fn(),
            }),
          ),
        ),
        { container },
      );
      using _timers = fakeTimers();
      const [first, second] = optionButtons(screen.container);
      const firstRect = first!.getBoundingClientRect();
      const secondRect = second!.getBoundingClientRect();
      const x = Math.round(firstRect.left + firstRect.width / 2);
      const firstPoint = { x, y: Math.floor(firstRect.bottom) - 1 };
      const secondPoint = { x, y: Math.ceil(secondRect.top) + 1 };
      expect(optionAt(firstPoint)).toBe(first);
      expect(optionAt(secondPoint)).toBe(second);
      expect(secondPoint.y - firstPoint.y).toBeLessThanOrEqual(8);

      await act(async () => {
        dispatchClick(first!, firstPoint, 1);
        if (firstInserted) vi.advanceTimersByTime(SINGLE_CLICK_INSERT_DELAY_MS);
      });
      await act(async () => {
        if (pairedByOs) dispatchDoubleClick(second!, secondPoint);
        else dispatchClick(second!, secondPoint, 1);
        vi.advanceTimersByTime(SINGLE_CLICK_INSERT_DELAY_MS);
      });
      expect(onSendReply).not.toHaveBeenCalled();
      expect(onFillDraft).toHaveBeenLastCalledWith(OPTIONS[1]!.prompt);
      expect(onFillDraft).toHaveBeenCalledTimes(firstInserted ? 2 : 1);
    },
  );

  it("inserts immediately on keyboard activation (detail === 0) and cancels pending pointer insert on refresh or dismiss", async () => {
    const onFillDraft = vi.fn();
    const onRefresh = vi.fn();
    const onDismiss = vi.fn();
    await using screen = await renderCard({ onFillDraft, onRefresh, onDismiss });
    const firstOption = optionButtons(screen.container)[0];
    expect(firstOption).toBeDefined();

    // Keyboard click (detail === 0) inserts synchronously without waiting for the pointer double-click delay.
    await act(async () => {
      firstOption!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    });
    expect(onFillDraft).toHaveBeenCalledTimes(1);
    expect(onFillDraft).toHaveBeenCalledWith(OPTIONS[0]!.prompt);

    // Refresh and dismiss each cancel a pending pointer insert timer before it can fire.
    using _timers = fakeTimers();
    await act(async () => {
      firstOption!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 1, clientX: 50, clientY: 50 }),
      );
    });
    const refreshButton = screen.container.querySelector(
      'button[aria-label="Refresh suggested replies"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      refreshButton!.click();
      vi.advanceTimersByTime(300);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onFillDraft).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstOption!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 1, clientX: 50, clientY: 50 }),
      );
    });
    const dismissButton = screen.container.querySelector(
      'button[aria-label="Dismiss suggested replies"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      dismissButton!.click();
      vi.advanceTimersByTime(300);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onFillDraft).toHaveBeenCalledTimes(1);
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
    const firstOption = optionButtons(screen.container)[0];
    expect(firstOption).toBeDefined();
    await userEvent.hover(firstOption!);
    await vi.waitFor(() => {
      const popup = document.querySelector('[data-slot="tooltip-popup"]');
      expect(popup?.textContent).toContain(OPTIONS[0]!.prompt);
      expect(popup?.textContent).toContain("Click to insert · Double-click to send");
    });
  });

  it("renders full labels when wide enough and clips headline and rows with CSS ellipsis when narrow", async () => {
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

    const firstOption = optionButtons(screen.container)[0]!;
    const labelSpan = firstOption.querySelector("[data-quick-reply-label]") as HTMLSpanElement;
    const badgeSpan = firstOption.querySelector("[data-quick-reply-badge]") as HTMLSpanElement;
    const headlineSpan = screen.container.querySelector(
      '[data-slot="composer-banner-content"] span',
    ) as HTMLSpanElement;
    expect(labelSpan).not.toBeNull();
    expect(badgeSpan.textContent).toBe("Recommended");
    expect(headlineSpan.textContent).toBe(longHeadline);

    // Wide composer: the 90-char label fits on a single line without clipping and Recommended sits right next to it.
    expect(labelSpan.scrollWidth).toBeLessThanOrEqual(labelSpan.clientWidth + 1);
    expect(firstOption.getBoundingClientRect().right).toBeLessThanOrEqual(
      container.getBoundingClientRect().right + 1,
    );
    expect(
      badgeSpan.getBoundingClientRect().left - labelSpan.getBoundingClientRect().right,
    ).toBeLessThanOrEqual(16);

    // Narrow composer: CSS truncates both headline and row label inside the container while keeping Recommended visible.
    container.style.width = "280px";
    const narrowRight = container.getBoundingClientRect().right + 1;
    expect(firstOption.getBoundingClientRect().right).toBeLessThanOrEqual(narrowRight);
    expect(badgeSpan.getBoundingClientRect().right).toBeLessThanOrEqual(
      firstOption.getBoundingClientRect().right + 1,
    );
    expect(labelSpan.scrollWidth).toBeGreaterThan(labelSpan.clientWidth);
    expect(getComputedStyle(labelSpan).textOverflow).toBe("ellipsis");
    expect(headlineSpan.getBoundingClientRect().right).toBeLessThanOrEqual(narrowRight);
    expect(headlineSpan.scrollWidth).toBeGreaterThan(headlineSpan.clientWidth);
    expect(getComputedStyle(headlineSpan).textOverflow).toBe("ellipsis");
  });

  it("aligns borderless rows onto the banner icon column and keeps the Recommended badge adjacent to short labels", async () => {
    const shortOptions: ReadonlyArray<QuickReplyOption> = [
      { id: "0:yes", label: "Yes", prompt: "Yes", recommended: true },
      { id: "1:no", label: "No", prompt: "No", recommended: false },
      { id: "2:later", label: "Later", prompt: "Later", recommended: false },
    ];
    const container = document.createElement("div");
    container.style.width = "640px";
    await using screen = await render(
      createElement(
        SharedTooltipProvider,
        null,
        createElement(
          ComposerBanner.Root,
          null,
          createElement(QuickReplySuggestionsCard, {
            headline: null,
            options: shortOptions,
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

    const headerIcon = screen.container.querySelector(
      '[data-slot="composer-banner-icon"]',
    ) as HTMLElement;
    const rows = [...screen.container.querySelectorAll<HTMLDivElement>("[data-quick-reply-row]")];
    const group = screen.container.querySelector('[role="group"]') as HTMLDivElement;
    expect(rows).toHaveLength(3);
    const groupWidth = group.getBoundingClientRect().width;
    const headerIconLeft = headerIcon.getBoundingClientRect().left;
    for (const row of rows) {
      expect(Math.abs(row.getBoundingClientRect().width - groupWidth)).toBeLessThanOrEqual(2);
      const lead = row.querySelector("[data-quick-reply-lead]") as HTMLElement;
      expect(Math.abs(lead.getBoundingClientRect().left - headerIconLeft)).toBeLessThanOrEqual(1);
    }

    // Even on a wide composer with a 3-letter label, Recommended sits right next to the text.
    const firstLabel = rows[0]!.querySelector("[data-quick-reply-label]") as HTMLElement;
    const firstBadge = rows[0]!.querySelector("[data-quick-reply-badge]") as HTMLElement;
    expect(
      firstBadge.getBoundingClientRect().left - firstLabel.getBoundingClientRect().right,
    ).toBeLessThanOrEqual(16);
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
