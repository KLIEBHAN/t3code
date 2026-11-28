// Fork: clickable autocomplete reply-suggestion drawer rendered with native ComposerBanner slots.
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  MessageSquarePlusIcon,
  PencilLineIcon,
  RotateCwIcon,
  SendHorizontalIcon,
} from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { ComposerBanner } from "./ComposerBanner";
import type { QuickReplyOption } from "./quickReplySuggestions";
import type { DraftCompletionModel } from "./useDraftCompletion";
import { useQuickReplySuggestions } from "./useQuickReplySuggestions";

export interface QuickReplySuggestionsCardProps {
  readonly headline: string | null;
  readonly options: ReadonlyArray<QuickReplyOption>;
  readonly loading: boolean;
  readonly onSendReply: (text: string) => Promise<void> | void;
  readonly onFillDraft?: (text: string) => void;
  readonly onRefresh: () => void;
  readonly onDismiss: () => void;
}

/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
/**
 * Compact autocomplete reply-suggestion drawer mounted inside `ComposerBanner.Root`.
 * Shows up to 3 selectable options with full-text hover tooltips, an inline preview and
 * send/edit bar above the options once selected (keeping option buttons stationary for
 * double-click send in bottom-anchored composers), and `Escape` to clear or dismiss.
 */
export function QuickReplySuggestionsCard({
  headline,
  options,
  loading,
  onSendReply,
  onFillDraft,
  onRefresh,
  onDismiss,
}: QuickReplySuggestionsCardProps) {
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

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

  const activeOption =
    selectedOptionId !== null
      ? (options.find((option) => option.id === selectedOptionId) ?? null)
      : null;
  const pendingReplyText = activeOption?.prompt.trim() ?? "";
  const canSend = pendingReplyText.length > 0 && !sending;

  const sendText = (rawText: string) => {
    const trimmed = rawText.trim();
    if (trimmed.length === 0 || sending) return;
    setSending(true);
    void Promise.resolve(onSendReply(trimmed)).then(
      () => {
        setSending(false);
        setSelectedOptionId(null);
      },
      () => {
        setSending(false);
      },
    );
  };

  const handleSend = () => {
    if (!canSend) return;
    sendText(pendingReplyText);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      if (activeOption !== null) {
        setSelectedOptionId(null);
      } else {
        onDismiss();
      }
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && canSend) {
      event.preventDefault();
      sendText(pendingReplyText);
    }
  };

  const handleFillDraft = () => {
    if (!onFillDraft || pendingReplyText.length === 0 || sending) return;
    onFillDraft(pendingReplyText);
    setSelectedOptionId(null);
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
                onClick={onRefresh}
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
                onClick={onDismiss}
              />
            }
          />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>

      <ComposerBanner.Body className="flex flex-col gap-2 pe-2 pt-0.5 pb-1.5">
        {/* Render above the chips so expanding the preview grows upward in the bottom-anchored
            composer and never shifts the clicked chip away before a double-click's second tap. */}
        {activeOption !== null ? (
          <div
            data-quick-reply-preview="true"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/35 px-2.5 py-1.5 transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none"
          >
            <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-foreground/90 text-xs leading-relaxed">
              {activeOption.prompt}
            </p>
            <div className="ms-auto flex shrink-0 items-center gap-1.5">
              {onFillDraft !== undefined ? (
                <Button
                  disabled={sending}
                  size="xs"
                  variant="ghost-muted"
                  onClick={handleFillDraft}
                >
                  <PencilLineIcon aria-hidden="true" />
                  Edit in composer
                </Button>
              ) : null}
              <Button
                data-quick-reply-send="true"
                disabled={!canSend}
                size="xs"
                type="button"
                variant="default"
                onClick={handleSend}
              >
                {sending ? (
                  <Spinner size="xs" aria-hidden="true" />
                ) : (
                  <SendHorizontalIcon aria-hidden="true" />
                )}
                Send
              </Button>
            </div>
          </div>
        ) : null}

        <div
          role="group"
          aria-label="Suggested replies"
          className="flex flex-wrap items-center gap-1.5"
        >
          {options.map((option) => {
            const isSelected = activeOption?.id === option.id;
            return (
              <SharedTooltipTrigger
                key={option.id}
                label={
                  <span className="flex max-w-sm flex-col gap-1 whitespace-normal break-words text-left">
                    <span>{option.prompt}</span>
                    <span className="text-2xs opacity-75">
                      Click to preview · Double-click to send
                    </span>
                  </span>
                }
                side="top"
                render={
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    disabled={sending}
                    onClick={(event) => {
                      if (event.detail > 1) return;
                      setSelectedOptionId((current) => (current === option.id ? null : option.id));
                    }}
                    onDoubleClick={() => sendText(option.prompt)}
                    className={cn(
                      "inline-flex min-h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-left text-xs leading-4 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60",
                      isSelected
                        ? "border-primary bg-primary/10 text-foreground ring-1 ring-inset ring-primary/20"
                        : "border-input bg-background/80 text-foreground/90 hover:border-foreground/25 hover:bg-accent/60 hover:text-foreground dark:bg-input/32 dark:hover:bg-input/55",
                    )}
                  >
                    <span className="min-w-0 truncate">{option.label}</span>
                    {option.recommended ? (
                      <span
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
  readonly onSendReply: (text: string) => Promise<void> | void;
  readonly onFillDraft: (text: string) => void;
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

  if (quickReplies.dismissed || (!quickReplies.loading && quickReplies.options.length === 0)) {
    return null;
  }

  return (
    <ComposerBanner.Attachment className="transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none">
      <ComposerBanner.Root data-chat-composer-quick-replies="true" variant="default">
        <QuickReplySuggestionsCard
          key={quickReplies.scopeKey ?? "quick-replies"}
          headline={quickReplies.headline}
          options={quickReplies.options}
          loading={quickReplies.loading}
          onSendReply={props.onSendReply}
          onFillDraft={props.onFillDraft}
          onRefresh={quickReplies.refresh}
          onDismiss={() => {
            quickReplies.dismiss();
            props.onRestoreFocus?.();
          }}
        />
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
