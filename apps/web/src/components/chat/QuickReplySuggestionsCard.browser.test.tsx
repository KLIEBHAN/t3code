import { createElement, useState } from "react";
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
    label: "Keep strict schemas for API contracts and add a…",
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
          loading: props.loading ?? false,
          onSendReply: props.onSendReply ?? vi.fn(),
          ...(props.onFillDraft !== undefined ? { onFillDraft: props.onFillDraft } : {}),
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

  it("shows the headline and option buttons without a footer until one is selected", async () => {
    await using screen = await renderCard({
      headline: "Which approach should we take?",
      onFillDraft: vi.fn(),
    });
    expect(screen.container.textContent).toContain("Which approach should we take?");
    expect(screen.container.textContent).toContain("Recommended");
    expect(screen.container.querySelector("[data-quick-reply-preview]")).toBeNull();

    const firstOption = screen.container.querySelectorAll("button[aria-pressed]")[0] as
      | HTMLButtonElement
      | undefined;
    expect(firstOption?.getAttribute("aria-pressed")).toBe("false");

    await act(async () => firstOption!.click());
    expect(firstOption?.getAttribute("aria-pressed")).toBe("true");
    const preview = screen.container.querySelector("[data-quick-reply-preview]");
    expect(preview?.textContent).toContain(OPTIONS[0]!.prompt);
    expect(preview?.textContent).toContain("Edit in composer");
    expect(preview?.textContent).toContain("Send");

    // Clicking the selected option again toggles the preview closed.
    await act(async () => firstOption!.click());
    expect(firstOption?.getAttribute("aria-pressed")).toBe("false");
    expect(screen.container.querySelector("[data-quick-reply-preview]")).toBeNull();
  });

  it("sends the selected full prompt via Send without submitting an enclosing composer form", async () => {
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
              headline: null,
              options: OPTIONS,
              loading: false,
              onSendReply,
              onRefresh: vi.fn(),
              onDismiss: vi.fn(),
            }),
          ),
        ),
      ),
    );
    expect(screen.container.querySelectorAll("form")).toHaveLength(1);
    const firstOption = screen.container.querySelectorAll("button[aria-pressed]")[0] as
      | HTMLButtonElement
      | undefined;
    await act(async () => firstOption!.click());

    const sendButton = screen.container.querySelector(
      '[data-quick-reply-send="true"]',
    ) as HTMLButtonElement | null;
    expect(sendButton).not.toBeNull();
    await act(async () => sendButton!.click());
    expect(onOuterSubmit).not.toHaveBeenCalled();
    expect(onSendReply).toHaveBeenCalledWith(OPTIONS[0]!.prompt);
    expect(screen.container.querySelector("[data-quick-reply-preview]")).toBeNull();
  });

  it("fills the composer draft via Edit in composer", async () => {
    const onFillDraft = vi.fn();
    await using screen = await renderCard({ onFillDraft });
    const secondOption = screen.container.querySelectorAll("button[aria-pressed]")[1] as
      | HTMLButtonElement
      | undefined;
    await act(async () => secondOption!.click());

    const buttons = [...screen.container.querySelectorAll("button")];
    const editButton = buttons.find((button) => button.textContent?.includes("Edit in composer"));
    expect(editButton).toBeDefined();
    await act(async () => editButton!.click());
    expect(onFillDraft).toHaveBeenCalledWith(OPTIONS[1]!.prompt);
    expect(screen.container.querySelector("[data-quick-reply-preview]")).toBeNull();
  });

  it("keeps chips stationary under the cursor for real double-click send in a bottom-anchored composer", async () => {
    const onSendReply = vi.fn();
    await using screen = await render(
      createElement(
        SharedTooltipProvider,
        null,
        createElement(
          "div",
          { style: { position: "fixed", insetInline: 0, bottom: 0, width: "640px" } },
          createElement(
            ComposerBanner.Root,
            null,
            createElement(QuickReplySuggestionsCard, {
              headline: "Pick an option?",
              options: OPTIONS,
              loading: false,
              onSendReply,
              onFillDraft: vi.fn(),
              onRefresh: vi.fn(),
              onDismiss: vi.fn(),
            }),
          ),
        ),
      ),
    );
    const secondOption = screen.container.querySelectorAll("button[aria-pressed]")[1] as
      | HTMLButtonElement
      | undefined;
    expect(secondOption).toBeDefined();
    const beforeRect = secondOption!.getBoundingClientRect();

    // First click opens the preview above the chips without moving the chips vertically.
    await userEvent.click(secondOption!);
    expect(screen.container.querySelector("[data-quick-reply-preview]")).not.toBeNull();
    const afterRect = secondOption!.getBoundingClientRect();
    expect(Math.abs(afterRect.top - beforeRect.top)).toBeLessThanOrEqual(1);

    // Real pointer double-click hits the stationary chip and sends immediately.
    await userEvent.dblClick(secondOption!);
    expect(onSendReply).toHaveBeenCalledWith(OPTIONS[1]!.prompt);
  });

  it("clears selection on Escape and dismisses on a second Escape", async () => {
    const onDismiss = vi.fn();
    await using screen = await renderCard({ onDismiss });
    const card = screen.container.querySelector('[data-quick-reply-suggestions="composer"]')!;
    const firstOption = screen.container.querySelectorAll("button[aria-pressed]")[0] as
      | HTMLButtonElement
      | undefined;

    await act(async () => firstOption!.click());
    expect(screen.container.querySelector("[data-quick-reply-preview]")).not.toBeNull();

    await act(async () => {
      card.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(screen.container.querySelector("[data-quick-reply-preview]")).toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();

    await act(async () => {
      card.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("shows the full untruncated prompt in a tooltip on hover", async () => {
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
    });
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
