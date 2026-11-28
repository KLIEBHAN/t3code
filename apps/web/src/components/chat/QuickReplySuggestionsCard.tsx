// Fork: clickable autocomplete reply-suggestion drawer rendered with native ComposerBanner slots.
import type { ScopedThreadRef } from "@t3tools/contracts";
import { MessageSquarePlusIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useStableCallback } from "../../hooks/useStableCallback";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { ComposerBanner } from "./ComposerBanner";
import type { QuickReplyOption } from "./quickReplySuggestions";
import type { DraftCompletionModel } from "./useDraftCompletion";
import { useQuickReplySuggestions } from "./useQuickReplySuggestions";

// Wait briefly on pointer click 1 so a double-click's second tap hits the stationary button
// before a multi-line suggestion can grow the bottom-anchored editor upward.
const SINGLE_CLICK_INSERT_DELAY_MS = 220;
// Guard against slow OS double-clicks (220-550ms) landing on a shifted sibling button at the same spot.
const DOUBLE_CLICK_GUARD_MS = 550;
const DOUBLE_CLICK_MAX_DISTANCE_PX = 8;

interface PointerClickRecord {
  readonly optionId: string;
  readonly prompt: string;
  readonly button: HTMLButtonElement;
  readonly x: number;
  readonly y: number;
  readonly rectTop: number;
  readonly rectLeft: number;
  readonly timeStamp: number;
  readonly inserted: boolean;
}

function rectContainsPoint(rect: DOMRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function didPreviousButtonShiftAway(
  last: PointerClickRecord | null,
  event: { readonly clientX: number; readonly clientY: number; readonly timeStamp: number },
): last is PointerClickRecord {
  if (last === null || !last.inserted || !last.button.isConnected) {
    return false;
  }
  const elapsed = event.timeStamp - last.timeStamp;
  if (
    elapsed < 0 ||
    elapsed > DOUBLE_CLICK_GUARD_MS ||
    Math.hypot(event.clientX - last.x, event.clientY - last.y) > DOUBLE_CLICK_MAX_DISTANCE_PX
  ) {
    return false;
  }
  const currentRect = last.button.getBoundingClientRect();
  const moved =
    Math.abs(currentRect.top - last.rectTop) > 1 || Math.abs(currentRect.left - last.rectLeft) > 1;
  return moved && !rectContainsPoint(currentRect, last.x, last.y);
}

/**
 * Returns true when at least two options exist and no adjacent pair fits on one row,
 * using intrinsic label/badge measurements so full-width styling never oscillates.
 */
function shouldStackFullWidth(group: HTMLDivElement): boolean {
  const containerWidth = group.clientWidth;
  if (containerWidth <= 0) return false;
  const buttons = [...group.querySelectorAll<HTMLButtonElement>("button[data-quick-reply-option]")];
  if (buttons.length < 2) return false;
  const groupGap = Number.parseFloat(getComputedStyle(group).columnGap) || 0;
  const naturalWidths = buttons.map((button) => {
    const style = getComputedStyle(button);
    const label = button.querySelector<HTMLElement>("[data-quick-reply-label]");
    const badge = button.querySelector<HTMLElement>("[data-quick-reply-badge]");
    const labelWidth = label?.scrollWidth ?? 0;
    const badgeWidth = badge ? badge.getBoundingClientRect().width : 0;
    const innerGap = badge ? Number.parseFloat(style.columnGap) || 0 : 0;
    const chrome =
      (Number.parseFloat(style.paddingLeft) || 0) +
      (Number.parseFloat(style.paddingRight) || 0) +
      (Number.parseFloat(style.borderLeftWidth) || 0) +
      (Number.parseFloat(style.borderRightWidth) || 0);
    return Math.ceil(labelWidth + badgeWidth + innerGap + chrome);
  });
  for (let index = 1; index < naturalWidths.length; index += 1) {
    if (
      (naturalWidths[index - 1] ?? 0) + groupGap + (naturalWidths[index] ?? 0) <=
      containerWidth
    ) {
      return false;
    }
  }
  return true;
}

export interface QuickReplySuggestionsCardProps {
  readonly headline: string | null;
  readonly options: ReadonlyArray<QuickReplyOption>;
  readonly activePrompt?: string | null | undefined;
  readonly loading: boolean;
  readonly onSendReply: (text: string) => Promise<void> | void;
  readonly onFillDraft: (text: string) => void;
  readonly onRefresh: () => void;
  readonly onDismiss: () => void;
}

/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
/**
 * Compact autocomplete reply-suggestion drawer mounted inside `ComposerBanner.Root`.
 * Shows up to 3 clickable options with full-text hover tooltips: single click inserts the
 * prompt directly into the composer, double-click sends immediately, and `Escape` dismisses.
 */
export function QuickReplySuggestionsCard({
  headline,
  options,
  activePrompt,
  loading,
  onSendReply,
  onFillDraft,
  onRefresh,
  onDismiss,
}: QuickReplySuggestionsCardProps) {
  const [sending, setSending] = useState(false);
  const [pendingInsertOptionId, setPendingInsertOptionId] = useState<string | null>(null);
  const pendingInsertTimerRef = useRef<number | null>(null);
  const lastPointerClickRef = useRef<PointerClickRecord | null>(null);
  const [singleColumn, setSingleColumn] = useState(false);
  const [group, setGroup] = useState<HTMLDivElement | null>(null);

  const clearPendingInsertTimer = () => {
    if (pendingInsertTimerRef.current !== null) {
      window.clearTimeout(pendingInsertTimerRef.current);
      pendingInsertTimerRef.current = null;
    }
  };

  const cancelPendingInsert = () => {
    clearPendingInsertTimer();
    lastPointerClickRef.current = null;
    setPendingInsertOptionId(null);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears a pending pointer single-click timer on unmount
  useEffect(
    () => () => {
      if (pendingInsertTimerRef.current !== null) {
        window.clearTimeout(pendingInsertTimerRef.current);
        pendingInsertTimerRef.current = null;
      }
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures rendered chip widths against container width so single-column rows fill the available width
  useLayoutEffect(() => {
    if (!group) return;
    const measure = () => {
      const next = shouldStackFullWidth(group);
      setSingleColumn((current) => (current === next ? current : next));
    };
    measure();
    const stopObserving = observeResize([group], measure);
    const mutations = new MutationObserver(measure);
    mutations.observe(group, { childList: true, subtree: true, characterData: true });
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      stopObserving();
      mutations.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [group]);

  if (!loading && options.length === 0) return null;

  if (loading && options.length === 0) {
    return (
      <ComposerBanner.Row data-quick-reply-suggestions="loading">
        <ComposerBanner.Icon>
          <Spinner size="xs" tone="muted" aria-hidden="true" />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <span role="status" aria-live="polite" className="truncate text-muted-foreground">
            Loading reply suggestions…
          </span>
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          <SharedTooltipTrigger
            label="Dismiss suggested replies"
            render={
              <ComposerBanner.Dismiss aria-label="Dismiss suggested replies" onClick={onDismiss} />
            }
          />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
    );
  }

  const sendText = (rawText: string) => {
    const trimmed = rawText.trim();
    if (trimmed.length === 0 || sending) return;
    setSending(true);
    void Promise.resolve(onSendReply(trimmed)).then(
      () => {
        setSending(false);
      },
      () => {
        setSending(false);
      },
    );
  };

  const handleRefreshClick = () => {
    cancelPendingInsert();
    onRefresh();
  };

  const handleDismissClick = () => {
    cancelPendingInsert();
    onDismiss();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      handleDismissClick();
    }
  };

  return (
    <div
      data-quick-reply-suggestions="composer"
      onKeyDown={handleKeyDown}
      className="flex min-w-0 flex-col"
    >
      <ComposerBanner.Row>
        <ComposerBanner.Icon>
          <MessageSquarePlusIcon aria-hidden="true" />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          {headline !== null ? (
            <SharedTooltipTrigger
              label={
                <span className="block max-w-sm whitespace-normal break-words text-left">
                  {headline}
                </span>
              }
              side="top"
              render={
                <span className="min-w-0 truncate font-medium text-foreground/85">{headline}</span>
              }
            />
          ) : (
            <span className="truncate font-medium text-muted-foreground">Suggested replies</span>
          )}
        </ComposerBanner.Content>
        <ComposerBanner.Actions className="gap-0.5">
          <SharedTooltipTrigger
            label="Refresh suggested replies"
            render={
              <Button
                aria-label="Refresh suggested replies"
                disabled={loading || sending}
                size="icon-xs"
                variant="ghost-muted"
                onClick={handleRefreshClick}
              >
                <RotateCwIcon
                  ref={loading ? observeVisibleAnimation : undefined}
                  className={cn(loading && "motion-safe:visible-animate-spin")}
                />
              </Button>
            }
          />
          <SharedTooltipTrigger
            label="Dismiss suggested replies"
            render={
              <ComposerBanner.Dismiss
                aria-label="Dismiss suggested replies"
                disabled={sending}
                onClick={handleDismissClick}
              />
            }
          />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>

      <ComposerBanner.Body className="flex flex-col gap-2 pe-2 pt-0.5 pb-1.5">
        <div
          ref={setGroup}
          role="group"
          aria-label="Suggested replies"
          data-quick-reply-layout={singleColumn ? "single-column" : "wrap"}
          className="flex flex-wrap items-center gap-1.5"
        >
          {options.map((option) => {
            const isSelected =
              pendingInsertOptionId !== null
                ? pendingInsertOptionId === option.id
                : activePrompt !== undefined &&
                  activePrompt !== null &&
                  activePrompt === option.prompt;
            return (
              <SharedTooltipTrigger
                key={option.id}
                label={
                  <span className="flex max-w-sm flex-col gap-1 whitespace-normal break-words text-left">
                    <span>{option.prompt}</span>
                    <span className="text-2xs opacity-75">
                      Click to insert · Double-click to send
                    </span>
                  </span>
                }
                side="top"
                render={
                  <button
                    type="button"
                    data-quick-reply-option="true"
                    aria-pressed={isSelected}
                    disabled={sending}
                    onClick={(event) => {
                      if (event.detail > 1 || sending) return;
                      if (event.detail === 0) {
                        cancelPendingInsert();
                        onFillDraft(option.prompt);
                        return;
                      }
                      const previous = lastPointerClickRef.current;
                      if (
                        previous !== null &&
                        previous.optionId !== option.id &&
                        didPreviousButtonShiftAway(previous, event)
                      ) {
                        cancelPendingInsert();
                        sendText(previous.prompt);
                        return;
                      }
                      clearPendingInsertTimer();
                      const buttonRect = event.currentTarget.getBoundingClientRect();
                      const record: PointerClickRecord = {
                        optionId: option.id,
                        prompt: option.prompt,
                        button: event.currentTarget,
                        x: event.clientX,
                        y: event.clientY,
                        rectTop: buttonRect.top,
                        rectLeft: buttonRect.left,
                        timeStamp: event.timeStamp,
                        inserted: false,
                      };
                      lastPointerClickRef.current = record;
                      setPendingInsertOptionId(option.id);
                      pendingInsertTimerRef.current = window.setTimeout(() => {
                        pendingInsertTimerRef.current = null;
                        if (lastPointerClickRef.current === record) {
                          lastPointerClickRef.current = { ...record, inserted: true };
                        }
                        setPendingInsertOptionId(null);
                        onFillDraft(option.prompt);
                      }, SINGLE_CLICK_INSERT_DELAY_MS);
                    }}
                    onDoubleClick={(event) => {
                      const previous = lastPointerClickRef.current;
                      cancelPendingInsert();
                      if (previous !== null && previous.optionId !== option.id) {
                        if (didPreviousButtonShiftAway(previous, event)) {
                          sendText(previous.prompt);
                        }
                        return;
                      }
                      sendText(option.prompt);
                    }}
                    className={cn(
                      "min-h-7 min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1 text-left text-xs leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60",
                      singleColumn ? "flex w-full justify-between" : "inline-flex",
                      isSelected
                        ? "border-primary bg-primary/10 text-foreground ring-1 ring-inset ring-primary/20"
                        : "border-input bg-background/80 text-foreground/90 hover:border-foreground/25 hover:bg-accent/60 hover:text-foreground dark:bg-input/32 dark:hover:bg-input/55",
                    )}
                  >
                    <span data-quick-reply-label="true" className="min-w-0 truncate">
                      {option.label}
                    </span>
                    {option.recommended ? (
                      <span
                        data-quick-reply-badge="true"
                        className={cn(
                          "shrink-0 text-2xs",
                          isSelected ? "text-primary" : "text-muted-foreground",
                        )}
                      >
                        Recommended
                      </span>
                    ) : null}
                  </button>
                }
              />
            );
          })}
        </div>
      </ComposerBanner.Body>
    </div>
  );
}
/* oxlint-enable t3code/no-untranslated-copy */

/**
 * Isolates the `visibleTurnItemsAtom` subscription from `ChatComposer` so settled turn-item updates
 * only re-render the quick-reply banner rather than the entire composer tree.
 */
export function ComposerQuickReplyBanner(props: {
  readonly threadRef: ScopedThreadRef;
  readonly model?: DraftCompletionModel | undefined;
  readonly fallbackSuggestion?: string | null | undefined;
  readonly activePrompt?: string | null | undefined;
  readonly onSendReply: (text: string) => Promise<void> | void;
  readonly onFillDraft: (text: string) => void;
  readonly onDismiss?: () => void;
  readonly onRegisterDismiss?: (dismiss: (() => void) | null) => void;
  readonly onRestoreFocus?: () => void;
}) {
  const quickReplies = useQuickReplySuggestions({
    threadRef: props.threadRef,
    enabled: true,
    isRunning: false,
    hasPendingFormalRequest: false,
    model: props.model,
    fallbackSuggestion: props.fallbackSuggestion,
  });

  const visible =
    !quickReplies.dismissed && (quickReplies.loading || quickReplies.options.length > 0);
  const dismissBanner = useStableCallback(() => {
    quickReplies.dismiss();
    props.onDismiss?.();
    props.onRestoreFocus?.();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the active dismiss handler with ChatComposer so Escape in the editor dismisses the banner
  useEffect(() => {
    const register = props.onRegisterDismiss;
    if (!register) return;
    register(visible ? dismissBanner : null);
    return () => {
      register(null);
    };
  }, [dismissBanner, props.onRegisterDismiss, visible]);

  if (!visible) {
    return null;
  }

  return (
    <ComposerBanner.Attachment className="transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none">
      <ComposerBanner.Root data-chat-composer-quick-replies="true" variant="default">
        <QuickReplySuggestionsCard
          key={quickReplies.scopeKey ?? "quick-replies"}
          headline={quickReplies.headline}
          options={quickReplies.options}
          activePrompt={props.activePrompt}
          loading={quickReplies.loading}
          onSendReply={props.onSendReply}
          onFillDraft={props.onFillDraft}
          onRefresh={quickReplies.refresh}
          onDismiss={dismissBanner}
        />
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
