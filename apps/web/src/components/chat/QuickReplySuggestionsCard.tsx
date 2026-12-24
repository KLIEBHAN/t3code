// Fork: clickable autocomplete reply-suggestion drawer rendered with native ComposerBanner slots.
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ArrowUpIcon,
  CornerDownRightIcon,
  MessageSquarePlusIcon,
  RotateCwIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { ComposerBanner } from "./ComposerBanner";
import type { QuickReplyOption } from "./quickReplySuggestions";
import type { DraftCompletionModel } from "@t3tools/client-runtime/state/draft-completion";
import { useQuickReplySuggestions } from "./useQuickReplySuggestions";

// Wait briefly on pointer click 1 so a double-click's second tap hits the stationary row
// before a multi-line suggestion can grow the bottom-anchored editor upward.
const SINGLE_CLICK_INSERT_DELAY_MS = 220;
// Guard against slow OS double-clicks (220-550ms) landing on a shifted sibling row at the same spot.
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
 * Borderless reply-suggestion list mounted inside `ComposerBanner.Root`.
 * Shows up to 3 aligned rows with full-text hover tooltips: single click inserts into the
 * composer, double-click or the trailing send button sends immediately, and `Escape` dismisses.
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

  const schedulePointerInsert = (
    option: QuickReplyOption,
    event: MouseEvent<HTMLButtonElement>,
  ) => {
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
      lastPointerClickRef.current = { ...record, inserted: true };
      setPendingInsertOptionId(null);
      onFillDraft(option.prompt);
    }, SINGLE_CLICK_INSERT_DELAY_MS);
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

      <div
        role="group"
        aria-label="Suggested replies"
        className={cn(
          "flex flex-col pb-1",
          "[&>[data-quick-reply-row]+[data-quick-reply-row]]:before:pointer-events-none [&>[data-quick-reply-row]+[data-quick-reply-row]]:before:absolute [&>[data-quick-reply-row]+[data-quick-reply-row]]:before:top-0 [&>[data-quick-reply-row]+[data-quick-reply-row]]:before:start-[calc(var(--composer-banner-icon-column)+0.25rem)] [&>[data-quick-reply-row]+[data-quick-reply-row]]:before:end-2 [&>[data-quick-reply-row]+[data-quick-reply-row]]:before:h-px [&>[data-quick-reply-row]+[data-quick-reply-row]]:before:bg-foreground/6",
          "[&>[data-quick-reply-row]:hover]:before:opacity-0 [&>[data-quick-reply-row]:hover+[data-quick-reply-row]]:before:opacity-0",
          "[&>[data-quick-reply-row][data-selected=true]]:before:opacity-0 [&>[data-quick-reply-row][data-selected=true]+[data-quick-reply-row]]:before:opacity-0",
        )}
      >
        {options.map((option) => {
          const isSelected =
            pendingInsertOptionId !== null
              ? pendingInsertOptionId === option.id
              : activePrompt !== undefined &&
                activePrompt !== null &&
                activePrompt === option.prompt;
          return (
            <div
              key={option.id}
              data-quick-reply-row="true"
              data-selected={isSelected ? "true" : undefined}
              className={cn(
                "group/row relative flex w-full min-w-0 items-center rounded-lg transition-colors duration-150",
                isSelected ? "bg-primary/10 text-foreground" : "hover:bg-foreground/5",
              )}
            >
              <SharedTooltipTrigger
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
                      schedulePointerInsert(option, event);
                    }}
                    onDoubleClick={(event) => {
                      if (sending) return;
                      const previous = lastPointerClickRef.current;
                      if (previous !== null && previous.optionId !== option.id) {
                        if (didPreviousButtonShiftAway(previous, event)) {
                          cancelPendingInsert();
                          sendText(previous.prompt);
                        } else {
                          // The OS paired clicks on two stationary neighbours; treat this one as a single click.
                          schedulePointerInsert(option, event);
                        }
                        return;
                      }
                      cancelPendingInsert();
                      sendText(option.prompt);
                    }}
                    className={cn(
                      "grid min-h-8 min-w-0 flex-1 cursor-pointer grid-cols-[var(--composer-banner-icon-column)_minmax(0,1fr)] items-center gap-x-1 rounded-lg py-1 pe-1 text-left text-xs leading-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60",
                      isSelected || option.recommended
                        ? "font-medium text-foreground"
                        : "text-foreground/82 group-hover/row:text-foreground",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      data-quick-reply-lead="true"
                      className={cn(
                        "flex w-(--composer-banner-icon-column) items-center justify-center",
                        isSelected || option.recommended
                          ? "text-primary"
                          : "text-muted-foreground/70 group-hover/row:text-muted-foreground",
                      )}
                    >
                      <CornerDownRightIcon className="size-3" />
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span data-quick-reply-label="true" className="min-w-0 truncate">
                        {option.label}
                      </span>
                      {option.recommended ? (
                        <span
                          data-quick-reply-badge="true"
                          className={cn(
                            "shrink-0 rounded-sm px-1.5 py-0.5 text-2xs font-medium leading-none",
                            isSelected
                              ? "bg-primary/20 text-primary"
                              : "bg-primary/14 text-primary",
                          )}
                        >
                          Recommended
                        </span>
                      ) : null}
                    </span>
                  </button>
                }
              />

              <span
                className={cn(
                  "me-0.5 flex shrink-0 items-center transition-opacity duration-150",
                  isSelected
                    ? "opacity-100"
                    : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100",
                )}
              >
                <SharedTooltipTrigger
                  label="Send immediately"
                  side="top"
                  render={
                    <Button
                      aria-label={`Send reply: ${option.label}`}
                      data-quick-reply-send="true"
                      disabled={sending}
                      size="icon-xs"
                      variant={isSelected ? "default" : "ghost-muted"}
                      onClick={() => {
                        cancelPendingInsert();
                        sendText(option.prompt);
                      }}
                    >
                      <ArrowUpIcon aria-hidden="true" />
                    </Button>
                  }
                />
              </span>
            </div>
          );
        })}
      </div>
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
  const dismissBanner = () => {
    quickReplies.dismiss();
    props.onDismiss?.();
    props.onRestoreFocus?.();
  };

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
