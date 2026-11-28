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

  it("never sends a different shifted option when a slow second click lands after a multi-line insert shifts buttons upward", async () => {
    const onFillDraft = vi.fn();
    const onSendReply = vi.fn();
    const multiLineOption: QuickReplyOption = {
      id: "0:multi-line",
      label: "First long option that grows the editor by about one chip height",
      prompt:
        "First long option that wraps across four lines in a narrow composer so inserting it shifts option two directly under the pointer.",
      recommended: true,
    };
    const secondOptionData: QuickReplyOption = {
      id: "1:wrong-option",
      label: "Second option that must never be sent by mistake",
      prompt: "Second option that must never be sent by mistake.",
      recommended: false,
    };
    const thirdOptionData: QuickReplyOption = {
      id: "2:third-option",
      label: "Third option below",
      prompt: "Third option below.",
      recommended: false,
    };
    const stackedOptions: ReadonlyArray<QuickReplyOption> = [
      multiLineOption,
      secondOptionData,
      thirdOptionData,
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
              options: stackedOptions,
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
            {
              className: "min-h-[calc(2lh+8px)] whitespace-pre-wrap break-words p-1 text-sm",
            },
            draft,
          ),
        ),
      );
    }
    await using screen = await render(createElement(Harness));
    const buttons = [
      ...screen.container.querySelectorAll("button[data-quick-reply-option]"),
    ] as HTMLButtonElement[];
    expect(buttons).toHaveLength(3);
    const rect0 = buttons[0]!.getBoundingClientRect();
    const clickX = rect0.left + rect0.width / 2;
    const clickY = rect0.top + rect0.height / 2;

    // Slow double-click: first click at (clickX, clickY), wait for 220ms insert to grow the editor.
    await userEvent.click(buttons[0]!);
    await vi.waitFor(() => {
      expect(onFillDraft).toHaveBeenCalledWith(multiLineOption.prompt);
    });

    // Confirm a different option button moved under the exact same pointer coordinates.
    const underPointer = document
      .elementFromPoint(clickX, clickY)
      ?.closest("button[data-quick-reply-option]") as HTMLButtonElement | null;
    expect(underPointer).not.toBeNull();
    expect(underPointer).not.toBe(buttons[0]);

    // Second click lands at the exact same pointer coordinates (~230-300ms after click 1, inside OS dblclick window).
    const shiftedRect = underPointer!.getBoundingClientRect();
    await userEvent.click(underPointer!, {
      position: { x: clickX - shiftedRect.left, y: clickY - shiftedRect.top },
    });

    // Must send the originally clicked option, never the shifted sibling that slid under the cursor.
    expect(onSendReply).toHaveBeenCalledTimes(1);
    expect(onSendReply).toHaveBeenCalledWith(multiLineOption.prompt);
    expect(onSendReply).not.toHaveBeenCalledWith(secondOptionData.prompt);
    expect(onSendReply).not.toHaveBeenCalledWith(thirdOptionData.prompt);
    expect(onFillDraft).toHaveBeenCalledTimes(1);
  });

  it("sends the originally clicked option when OS dblclick lands on a shifted sibling after insert", async () => {
    const onFillDraft = vi.fn();
    const onSendReply = vi.fn();
    const multiLineOption: QuickReplyOption = {
      id: "0:multi-line",
      label: "First long option that grows the editor by about one chip height",
      prompt:
        "First long option that wraps across four lines in a narrow composer so inserting it shifts option two directly under the pointer.",
      recommended: true,
    };
    const stackedOptions: ReadonlyArray<QuickReplyOption> = [multiLineOption, OPTIONS[1]!];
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
              options: stackedOptions,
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
            {
              className: "min-h-[calc(2lh+8px)] whitespace-pre-wrap break-words p-1 text-sm",
            },
            draft,
          ),
        ),
      );
    }
    await using screen = await render(createElement(Harness));
    const buttons = [
      ...screen.container.querySelectorAll("button[data-quick-reply-option]"),
    ] as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);
    const rect0 = buttons[0]!.getBoundingClientRect();
    const clickX = rect0.left + rect0.width / 2;
    const clickY = rect0.top + rect0.height / 2;

    await userEvent.click(buttons[0]!);
    await vi.waitFor(() => {
      expect(onFillDraft).toHaveBeenCalledWith(multiLineOption.prompt);
    });

    const underPointer = document
      .elementFromPoint(clickX, clickY)
      ?.closest("button[data-quick-reply-option]") as HTMLButtonElement | null;
    expect(underPointer).toBe(buttons[1]);

    // Simulate OS dblclick firing at the same screen coordinates on the sibling that shifted under the pointer.
    await act(async () => {
      underPointer!.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          detail: 2,
          clientX: clickX,
          clientY: clickY,
        }),
      );
    });
    expect(onSendReply).toHaveBeenCalledTimes(1);
    expect(onSendReply).toHaveBeenCalledWith(multiLineOption.prompt);
    expect(onSendReply).not.toHaveBeenCalledWith(OPTIONS[1]!.prompt);
  });

  it("inserts the second option instead of sending the first when clicking two stationary neighbors within 8px", async () => {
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
    const buttons = [
      ...screen.container.querySelectorAll("button[data-quick-reply-option]"),
    ] as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);
    const group = screen.container.querySelector('[role="group"]') as HTMLDivElement | null;
    expect(group).not.toBeNull();
    await vi.waitFor(() => {
      expect(group!.getAttribute("data-quick-reply-layout")).toBe("single-column");
    });

    const clickPoints: Array<{ x: number; y: number }> = [];
    const recordClick = (event: MouseEvent) => {
      clickPoints.push({ x: event.clientX, y: event.clientY });
    };
    group!.addEventListener("click", recordClick, true);

    const rect0 = buttons[0]!.getBoundingClientRect();
    const rect1 = buttons[1]!.getBoundingClientRect();
    // Playwright `position` is relative to the element's padding box (inset by the 1px border).
    const pos0 = { x: Math.round(rect0.width / 2), y: Math.floor(rect0.height) - 2 };
    const pos1 = { x: Math.round(rect1.width / 2), y: 0 };

    // Rapid clicks across the 6px gap before the 220ms insert timer fires: must insert option 1, never send option 0.
    await userEvent.click(buttons[0]!, { position: pos0 });
    await userEvent.click(buttons[1]!, { position: pos1 });
    expect(clickPoints).toHaveLength(2);
    expect(
      Math.hypot(clickPoints[1]!.x - clickPoints[0]!.x, clickPoints[1]!.y - clickPoints[0]!.y),
    ).toBeLessThanOrEqual(8);
    await vi.waitFor(() => {
      expect(onFillDraft).toHaveBeenCalledTimes(1);
    });
    expect(onFillDraft).toHaveBeenCalledWith(OPTIONS[1]!.prompt);
    expect(onSendReply).not.toHaveBeenCalled();

    // After 220ms insert without layout shift, clicking the neighbor within 550ms and 8px still inserts option 1.
    await userEvent.click(buttons[0]!, { position: pos0 });
    await vi.waitFor(() => {
      expect(onFillDraft).toHaveBeenCalledTimes(2);
    });
    expect(onFillDraft).toHaveBeenLastCalledWith(OPTIONS[0]!.prompt);
    expect(Math.abs(buttons[0]!.getBoundingClientRect().top - rect0.top)).toBeLessThanOrEqual(1);

    await userEvent.click(buttons[1]!, { position: pos1 });
    await vi.waitFor(() => {
      expect(onFillDraft).toHaveBeenCalledTimes(3);
    });
    expect(onFillDraft).toHaveBeenLastCalledWith(OPTIONS[1]!.prompt);
    expect(onSendReply).not.toHaveBeenCalled();

    // A cross-button OS dblclick without layout shift also never sends the first option.
    await userEvent.click(buttons[0]!, { position: pos0 });
    await vi.waitFor(() => {
      expect(onFillDraft).toHaveBeenCalledTimes(4);
    });
    await act(async () => {
      buttons[1]!.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          detail: 2,
          clientX: clickPoints[1]!.x,
          clientY: clickPoints[1]!.y,
        }),
      );
    });
    group!.removeEventListener("click", recordClick, true);
    expect(onSendReply).not.toHaveBeenCalled();
  });

  it("inserts immediately on keyboard activation (detail === 0) and cancels pending pointer insert on refresh or dismiss", async () => {
    const onFillDraft = vi.fn();
    const onRefresh = vi.fn();
    const onDismiss = vi.fn();
    await using screen = await renderCard({ onFillDraft, onRefresh, onDismiss });
    const firstOption = screen.container.querySelectorAll("button[data-quick-reply-option]")[0] as
      | HTMLButtonElement
      | undefined;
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
