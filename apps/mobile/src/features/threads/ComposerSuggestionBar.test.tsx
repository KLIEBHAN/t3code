// Fork: React tests for the mobile suggestion bar component.
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { announceForAccessibilityMock } = vi.hoisted(() => ({
  announceForAccessibilityMock: vi.fn(),
}));

vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn(),
  impactAsync: vi.fn(),
  ImpactFeedbackStyle: { Light: "light" },
}));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: announceForAccessibilityMock },
  Platform: { OS: "ios" },
  StyleSheet: { hairlineWidth: 1 },
  useWindowDimensions: () => ({ width: 393, height: 852, scale: 3, fontScale: 1 }),
  View: ({
    children,
    testID,
    className,
  }: {
    children?: ReactNode;
    testID?: string;
    className?: string;
  }) => (
    <div data-testid={testID} className={className}>
      {children}
    </div>
  ),
  ScrollView: ({
    children,
    horizontal,
    keyboardShouldPersistTaps,
    style,
  }: {
    children?: ReactNode;
    horizontal?: boolean;
    keyboardShouldPersistTaps?: string;
    style?: { readonly maxHeight?: number };
  }) => (
    <div
      data-scrollview="true"
      data-horizontal={horizontal ? "true" : "false"}
      data-keyboard-persist={keyboardShouldPersistTaps}
      data-max-height={style?.maxHeight === undefined ? undefined : String(style.maxHeight)}
    >
      {children}
    </div>
  ),
  Pressable: ({
    children,
    onPress,
    onLongPress,
    accessibilityLabel,
    accessibilityHint,
    accessibilityState,
    className,
    disabled,
    style,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    onLongPress?: () => void;
    accessibilityLabel?: string;
    accessibilityHint?: string;
    accessibilityState?: { readonly selected?: boolean; readonly expanded?: boolean };
    className?: string;
    disabled?: boolean;
    style?: { readonly maxWidth?: number };
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel}
      aria-expanded={accessibilityState?.expanded}
      aria-pressed={accessibilityState?.selected}
      className={className}
      data-hint={accessibilityHint}
      data-max-width={style?.maxWidth === undefined ? undefined : String(style.maxWidth)}
      disabled={disabled}
      onClick={onPress}
      onContextMenu={(event) => {
        event.preventDefault();
        onLongPress?.();
      }}
    >
      {children}
    </button>
  ),
}));
vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({
      children,
      testID,
      className,
    }: {
      children?: ReactNode;
      testID?: string;
      className?: string;
    }) => (
      <div data-testid={testID} className={className}>
        {children}
      </div>
    ),
  },
  FadeIn: { duration: () => ({ reduceMotion: () => undefined }) },
  FadeOut: { duration: () => ({ reduceMotion: () => undefined }) },
  ReduceMotion: { System: "system" },
}));
vi.mock("../../components/ui/GlassSurface", () => ({
  GlassSurface: ({ children }: { children?: ReactNode }) => <div data-glass="true">{children}</div>,
}));
vi.mock("../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ scale: 1 }),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string | { readonly ios: string } }) => (
    <span data-symbol={typeof name === "string" ? name : name.ios} />
  ),
}));
vi.mock("uniwind", () => ({
  withUniwind: <T,>(component: T) => component,
}));
vi.mock("@tabler/icons-react-native/IconCornerDownRight", () => ({
  default: () => <span data-symbol="android.corner-down-right" />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));

import { ComposerSuggestionBar } from "./ComposerSuggestionBar";

describe("ComposerSuggestionBar", () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    announceForAccessibilityMock.mockReset();
  });

  it("renders nothing when no suggestion is offered and nothing is loading", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <ComposerSuggestionBar
          draft=""
          suggestion={null}
          hasNextWord={false}
          pending={false}
          alternativeIndex={null}
          alternativeCount={0}
          onAcceptAll={vi.fn()}
          onAcceptNextWord={vi.fn()}
          onCycle={vi.fn()}
          onRefresh={vi.fn()}
          onDismiss={vi.fn()}
        />,
      ),
    );
    expect(container.innerHTML).toBe("");
    act(() => root.unmount());
  });

  it("wires accept, next word, cycle, refresh, and dismiss actions", async () => {
    const onAcceptAll = vi.fn();
    const onAcceptNextWord = vi.fn();
    const onCycle = vi.fn();
    const onRefresh = vi.fn();
    const onDismiss = vi.fn();

    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <ComposerSuggestionBar
          draft="Fix the te"
          suggestion="Fix the tests now"
          hasNextWord
          pending={false}
          alternativeIndex={1}
          alternativeCount={3}
          onAcceptAll={onAcceptAll}
          onAcceptNextWord={onAcceptNextWord}
          onCycle={onCycle}
          onRefresh={onRefresh}
          onDismiss={onDismiss}
        />,
      ),
    );

    expect(container.textContent).toContain("tests now");
    expect(container.textContent).toContain("2/3");
    expect(container.querySelector('[data-symbol="arrow.turn.down.right"]')).not.toBeNull();

    const button = (label: string) =>
      container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;

    expect(button("Accept suggestion")?.className).toContain("min-h-[44px]");
    expect(button("Accept next word")?.className).toContain("size-[44px]");
    expect(button("Next suggestion")?.className).toContain("min-h-[44px]");
    expect(button("Dismiss suggestion")?.className).toContain("size-[44px]");

    await act(async () => {
      button("Accept suggestion")?.click();
      button("Accept next word")?.click();
      button("Next suggestion")?.click();
      button("Next suggestion")?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      button("Dismiss suggestion")?.click();
    });

    expect(onAcceptAll).toHaveBeenCalledOnce();
    expect(onAcceptNextWord).toHaveBeenCalledOnce();
    expect(onCycle).toHaveBeenCalledOnce();
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });

  it("shows loading copy while fresh suggestions load", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <ComposerSuggestionBar
          draft=""
          suggestion={null}
          hasNextWord={false}
          pending
          alternativeIndex={null}
          alternativeCount={0}
          onAcceptAll={vi.fn()}
          onAcceptNextWord={vi.fn()}
          onCycle={vi.fn()}
          onRefresh={vi.fn()}
          onDismiss={vi.fn()}
        />,
      ),
    );
    expect(container.textContent).toContain("Loading suggestions…");
    expect(container.querySelector('[data-symbol="plus.bubble"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Accept next word"]')).toBeNull();
    act(() => root.unmount());
  });

  it("announces transient manual feedback on iOS and routes retry tap to onRefresh", async () => {
    const onCycle = vi.fn();
    const onRefresh = vi.fn();
    const onDismiss = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () =>
      root.render(
        <ComposerSuggestionBar
          draft=""
          suggestion={null}
          hasNextWord={false}
          pending={false}
          notice="error"
          alternativeIndex={null}
          alternativeCount={0}
          onAcceptAll={vi.fn()}
          onAcceptNextWord={vi.fn()}
          onCycle={onCycle}
          onRefresh={onRefresh}
          onDismiss={onDismiss}
        />,
      ),
    );

    expect(announceForAccessibilityMock).toHaveBeenCalledWith("Couldn't load suggestions");
    const retry = container.querySelector(
      'button[aria-label="Retry suggestions"]',
    ) as HTMLButtonElement | null;
    expect(retry?.dataset.hint).toBeUndefined();
    const dismiss = container.querySelector(
      'button[aria-label="Dismiss"]',
    ) as HTMLButtonElement | null;
    expect(dismiss).not.toBeNull();

    await act(async () => {
      retry?.click();
      dismiss?.click();
    });
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onCycle).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });

  it("renders borderless quick-reply rows, expands preview inline in place, and wires Edit/Send/LongPress/Refresh/Dismiss", async () => {
    const onPreviewQuickReply = vi.fn();
    const onFillQuickReply = vi.fn();
    const onSendQuickReply = vi.fn();
    const onRefresh = vi.fn();
    const onDismiss = vi.fn();
    const options = [
      {
        id: "0:yes, merge it now",
        label: "Yes, merge it now",
        prompt: "Yes, merge it now and verify the checks afterwards.",
        recommended: true,
      },
      {
        id: "1:run simulator first",
        label: "Run simulator first",
        prompt: "Run simulator first.",
        recommended: false,
      },
    ];

    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <ComposerSuggestionBar
          draft=""
          suggestion={null}
          hasNextWord={false}
          pending={false}
          alternativeIndex={null}
          alternativeCount={0}
          quickReplyScopeKey="scope-1"
          quickReplyHeadline="Should I merge now?"
          quickReplies={options}
          quickRepliesLoading={false}
          canSendQuickReply
          onPreviewQuickReply={onPreviewQuickReply}
          onFillQuickReply={onFillQuickReply}
          onSendQuickReply={onSendQuickReply}
          onAcceptAll={vi.fn()}
          onAcceptNextWord={vi.fn()}
          onCycle={vi.fn()}
          onRefresh={onRefresh}
          onDismiss={onDismiss}
        />,
      ),
    );

    const replyList = container.querySelector(
      '[data-testid="quick-reply-list"]',
    ) as HTMLDivElement | null;
    expect(replyList).not.toBeNull();
    expect(container.querySelector('[data-horizontal="true"]')).toBeNull();
    expect(container.querySelector('[data-symbol="plus.bubble"]')).not.toBeNull();
    expect(replyList?.querySelectorAll('[data-symbol="arrow.turn.down.right"]').length).toBe(2);
    expect(replyList?.querySelectorAll('[data-symbol="chevron.down"]').length).toBe(2);
    expect(container.textContent).toContain("Should I merge now?");
    expect(container.textContent).toContain("Recommended");

    const getFirstRow = () =>
      container.querySelector(
        'button[aria-label="Yes, merge it now and verify the checks afterwards., recommended"]',
      ) as HTMLButtonElement | null;
    const getSecondRow = () =>
      container.querySelector(
        'button[aria-label="Run simulator first."]',
      ) as HTMLButtonElement | null;

    expect(getFirstRow()?.getAttribute("aria-pressed")).toBe("false");
    expect(getFirstRow()?.getAttribute("aria-expanded")).toBe("false");
    expect(getFirstRow()?.className).toContain("w-full");
    expect(getFirstRow()?.dataset.maxWidth).toBeUndefined();

    // First tap expands inline inside the tapped row with the full prompt and Edit/Send actions.
    await act(async () => {
      getFirstRow()?.click();
    });
    expect(onPreviewQuickReply).toHaveBeenCalledTimes(1);
    const expandedFirstRow = getFirstRow();
    const secondRow = getSecondRow();
    expect(expandedFirstRow?.getAttribute("aria-pressed")).toBe("true");
    expect(expandedFirstRow?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-testid="quick-reply-expanded-item"]')).not.toBeNull();
    expect(
      container.querySelector(
        '[data-testid="quick-reply-expanded-item"] [data-symbol="chevron.up"]',
      ),
    ).not.toBeNull();
    const previewScroll = container.querySelector('[data-max-height="120"]');
    expect(previewScroll).not.toBeNull();
    expect(previewScroll?.textContent).toContain(
      "Yes, merge it now and verify the checks afterwards.",
    );
    const sendButton = container.querySelector(
      'button[aria-label="Send reply"]',
    ) as HTMLButtonElement | null;
    const editButton = container.querySelector(
      'button[aria-label="Edit reply in composer"]',
    ) as HTMLButtonElement | null;
    expect(sendButton).not.toBeNull();
    expect(editButton).not.toBeNull();
    // Actions render inline inside quick-reply-list, after option 1 and before option 2.
    expect(replyList?.contains(sendButton)).toBe(true);
    expect(
      Boolean(
        expandedFirstRow &&
        sendButton &&
        secondRow &&
        (expandedFirstRow.compareDocumentPosition(sendButton) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0 &&
        (sendButton.compareDocumentPosition(secondRow) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      ),
    ).toBe(true);

    // Tapping the expanded row again collapses the inline preview without sending.
    await act(async () => {
      getFirstRow()?.click();
    });
    expect(container.querySelector('button[aria-label="Send reply"]')).toBeNull();
    expect(getFirstRow()?.getAttribute("aria-expanded")).toBe("false");
    expect(onSendQuickReply).not.toHaveBeenCalled();

    // Expand option 1, then tap Send.
    await act(async () => {
      getFirstRow()?.click();
    });
    await act(async () => {
      (container.querySelector('button[aria-label="Send reply"]') as HTMLButtonElement)?.click();
    });
    expect(onSendQuickReply).toHaveBeenCalledWith(
      "Yes, merge it now and verify the checks afterwards.",
    );

    // Expand option 1, switch directly to option 2, and tap Edit.
    await act(async () => {
      getFirstRow()?.click();
    });
    await act(async () => {
      getSecondRow()?.click();
    });
    expect(getFirstRow()?.getAttribute("aria-expanded")).toBe("false");
    expect(getSecondRow()?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      (
        container.querySelector('button[aria-label="Edit reply in composer"]') as HTMLButtonElement
      )?.click();
    });
    expect(onFillQuickReply).toHaveBeenCalledWith("Run simulator first.");

    // Long press fills directly into composer.
    await act(async () => {
      getFirstRow()?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
    expect(onFillQuickReply).toHaveBeenLastCalledWith(
      "Yes, merge it now and verify the checks afterwards.",
    );

    // Refresh and Dismiss actions.
    await act(async () => {
      (
        container.querySelector('button[aria-label="Refresh replies"]') as HTMLButtonElement
      )?.click();
      (
        container.querySelector('button[aria-label="Dismiss replies"]') as HTMLButtonElement
      )?.click();
    });
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });

  it("shows quick-reply loading copy, disables refresh while loading, and hands off to inline mode when typing", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <ComposerSuggestionBar
          draft=""
          suggestion={null}
          hasNextWord={false}
          pending={false}
          alternativeIndex={null}
          alternativeCount={0}
          quickReplyScopeKey="scope-1"
          quickReplyHeadline={null}
          quickReplies={[]}
          quickRepliesLoading
          onAcceptAll={vi.fn()}
          onAcceptNextWord={vi.fn()}
          onCycle={vi.fn()}
          onRefresh={vi.fn()}
          onDismiss={vi.fn()}
        />,
      ),
    );
    expect(container.textContent).toContain("Loading replies…");
    const refreshButton = container.querySelector(
      'button[aria-label="Refresh replies"]',
    ) as HTMLButtonElement | null;
    expect(refreshButton?.disabled).toBe(true);

    // Non-empty draft hands off to the inline completion bar even if quickReplies props exist.
    await act(async () =>
      root.render(
        <ComposerSuggestionBar
          draft="Fix "
          suggestion="Fix the tests"
          hasNextWord
          pending={false}
          alternativeIndex={null}
          alternativeCount={0}
          quickReplyScopeKey="scope-1"
          quickReplies={[{ id: "0:ship", label: "Ship it", prompt: "Ship it", recommended: false }]}
          quickRepliesLoading={false}
          onAcceptAll={vi.fn()}
          onAcceptNextWord={vi.fn()}
          onCycle={vi.fn()}
          onRefresh={vi.fn()}
          onDismiss={vi.fn()}
        />,
      ),
    );
    expect(container.querySelector('[data-testid="quick-reply-list"]')).toBeNull();
    expect(container.textContent).toContain("the tests");
    act(() => root.unmount());
  });
});
