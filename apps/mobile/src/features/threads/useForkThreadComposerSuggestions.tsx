import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerConfig as T3ServerConfig } from "@t3tools/contracts/server";
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

import type { ComposerEditorHandle } from "../../components/ComposerEditor";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  getComposerDraftSnapshot,
  rememberComposerDraftSelection,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { ComposerSuggestionBar, ComposerSuggestionTriggerButton } from "./ComposerSuggestionBar";
import { runQuickReplySend } from "./composerSuggestions";
import { useComposerSuggestions } from "./useComposerSuggestions";

export interface ForkThreadComposerSuggestionsInput {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadDetailRef: ScopedThreadRef | null;
  readonly latestRun: Parameters<typeof useComposerSuggestions>[0]["latestRun"];
  readonly composerOwnerKey: string;
  readonly composerDraftKey: string;
  readonly draftMessage: string;
  readonly serverConfig: T3ServerConfig | null;
  readonly selectedProviderDriver: ProviderDriverKind | null;
  readonly selectedProviderBroken: boolean;
  readonly currentModelSelection: ModelSelection;
  readonly isSubmissionLocked: boolean;
  readonly isVoiceInputPresented: boolean;
  readonly hasQueuedEdit: boolean;
  readonly hasPendingRequests: boolean;
  readonly redirectsApproval: boolean;
  readonly connectionState: string;
  readonly canOperateThread: boolean;
  readonly modelUnavailable: boolean;
  readonly hasDraftContextRecords: boolean;
  readonly hasComposerMenuTrigger: boolean;
  readonly activeThreadBusy: boolean;
  readonly isFocused: boolean;
  readonly draftAttachmentsCount: number;
  readonly hasActiveContextImport: boolean;
  readonly sendBlockedReason: string | null;
  readonly pendingNativeImageCount: number;
  readonly pendingPastedTextAttachmentCount: number;
  readonly canApplyQuickReply: () => boolean;
  readonly inFlightThreadIdsRef: RefObject<Set<string>>;
  readonly inputRef: RefObject<ComposerEditorHandle | null>;
  readonly usesLargeControls: boolean;
  readonly onChangeDraftMessage: (text: string) => void;
  readonly onSelectionChange: (selection: { readonly start: number; readonly end: number }) => void;
  readonly onSubmitWithoutFlush: () => Promise<void>;
}

export interface ForkThreadComposerSuggestionsResult {
  readonly clear: () => void;
  readonly canTrigger: boolean;
  readonly suggestionBar: ReactNode;
  readonly triggerButton: ReactNode;
}

export function useForkThreadComposerSuggestions(
  input: ForkThreadComposerSuggestionsInput,
): ForkThreadComposerSuggestionsResult {
  const freshSessionArmed = useComposerDraftSettings(input.composerOwnerKey).freshContext === true;
  const allowsSuggestions =
    !input.isSubmissionLocked &&
    !freshSessionArmed &&
    !input.isVoiceInputPresented &&
    !input.hasQueuedEdit &&
    !input.hasPendingRequests &&
    !input.redirectsApproval &&
    input.connectionState === "connected" &&
    input.canOperateThread &&
    !input.modelUnavailable &&
    !input.selectedProviderBroken &&
    !input.hasDraftContextRecords &&
    !input.hasComposerMenuTrigger;

  const suggestions = useComposerSuggestions({
    environmentId: input.environmentId,
    threadId: input.threadId,
    threadDetailRef: input.threadDetailRef,
    latestRun: input.latestRun,
    draftKey: input.composerDraftKey,
    draft: input.draftMessage,
    serverConfig: input.serverConfig,
    selectedProviderDriver: input.selectedProviderDriver,
    selectedModelSelection: input.currentModelSelection,
    allowsSuggestions,
    offersAutomaticSuggestions: allowsSuggestions && !input.activeThreadBusy,
  });

  const applySuggestionText = (nextText: string) => {
    const end = { start: nextText.length, end: nextText.length };
    rememberComposerDraftSelection(input.composerDraftKey, nextText, end);
    input.onChangeDraftMessage(nextText);
    input.onSelectionChange(end);
  };

  // Direct quick-reply send requires an unfocused, attachment-free editor so uncommitted native iOS
  // edits or pending paste events cannot race programmatic draft replacement.
  const canSendQuickReply =
    (input.canOperateThread || input.connectionState !== "connected") &&
    !input.isFocused &&
    input.draftAttachmentsCount === 0 &&
    !input.hasActiveContextImport &&
    !input.isSubmissionLocked &&
    input.sendBlockedReason === null &&
    !input.modelUnavailable &&
    input.pendingNativeImageCount === 0 &&
    input.pendingPastedTextAttachmentCount === 0;

  const activeThreadKey = scopedThreadKey(input.environmentId, input.threadId);
  const latestQuickReplySendGuardRef = useRef({
    composerDraftKey: input.composerDraftKey,
    threadKey: activeThreadKey,
    isFocused: input.isFocused,
    canSendQuickReply,
    isSubmissionLocked: input.isSubmissionLocked,
    sendBlockedReason: input.sendBlockedReason,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest composer identity and send guards readable after awaiting native iOS editor flush
  useLayoutEffect(() => {
    latestQuickReplySendGuardRef.current = {
      composerDraftKey: input.composerDraftKey,
      threadKey: activeThreadKey,
      isFocused: input.isFocused,
      canSendQuickReply,
      isSubmissionLocked: input.isSubmissionLocked,
      sendBlockedReason: input.sendBlockedReason,
    };
  }, [
    activeThreadKey,
    canSendQuickReply,
    input.composerDraftKey,
    input.isFocused,
    input.isSubmissionLocked,
    input.sendBlockedReason,
  ]);

  const handlePreviewQuickReply = () => {
    if (input.isFocused) input.inputRef.current?.blur();
  };

  const handleFillQuickReply = (prompt: string) => {
    suggestions.suppressDraft(prompt);
    applySuggestionText(prompt);
    input.inputRef.current?.focus();
  };

  const handleSendQuickReply = (prompt: string) => {
    if (!canSendQuickReply) return;
    const startedDraftKey = input.composerDraftKey;
    const threadKey = activeThreadKey;
    void runQuickReplySend({
      prompt,
      threadKey,
      inFlightThreadIds: input.inFlightThreadIdsRef.current,
      flushNativeInput: () => input.inputRef.current?.flushPendingInput() ?? Promise.resolve(false),
      canStillSendEmptyDraft: () => {
        const latest = latestQuickReplySendGuardRef.current;
        const currentDraft = getComposerDraftSnapshot(startedDraftKey);
        return (
          latest.composerDraftKey === startedDraftKey &&
          latest.threadKey === threadKey &&
          !latest.isFocused &&
          latest.canSendQuickReply &&
          !latest.isSubmissionLocked &&
          latest.sendBlockedReason === null &&
          input.canApplyQuickReply() &&
          currentDraft.text.trim().length === 0 &&
          currentDraft.attachments.length === 0
        );
      },
      applyPrompt: applySuggestionText,
      dispatchWithoutFlush: input.onSubmitWithoutFlush,
    });
  };

  const suggestionBar = allowsSuggestions ? (
    <ComposerSuggestionBar
      draft={input.draftMessage}
      suggestion={suggestions.suggestion}
      hasNextWord={suggestions.nextWord !== null}
      pending={suggestions.pending}
      notice={suggestions.notice}
      alternativeIndex={suggestions.alternativeIndex}
      alternativeCount={suggestions.alternativeCount}
      quickReplyScopeKey={suggestions.quickReplyScopeKey}
      quickReplyHeadline={suggestions.quickReplyHeadline}
      quickReplies={suggestions.quickReplies}
      quickRepliesLoading={suggestions.quickRepliesLoading}
      canSendQuickReply={canSendQuickReply}
      onPreviewQuickReply={handlePreviewQuickReply}
      onFillQuickReply={handleFillQuickReply}
      onSendQuickReply={handleSendQuickReply}
      onAcceptAll={() => {
        const accepted = suggestions.acceptAll();
        if (accepted !== null) applySuggestionText(accepted);
      }}
      onAcceptNextWord={() => {
        const next = suggestions.acceptNextWord();
        if (next !== null) applySuggestionText(next);
      }}
      onCycle={suggestions.cycle}
      onRefresh={suggestions.refresh}
      onDismiss={suggestions.dismiss}
    />
  ) : null;

  const triggerButton = suggestions.canTrigger ? (
    <ComposerSuggestionTriggerButton
      size={input.usesLargeControls ? "large" : "regular"}
      onPress={suggestions.refresh}
    />
  ) : null;

  return {
    clear: suggestions.clear,
    canTrigger: suggestions.canTrigger,
    suggestionBar,
    triggerButton,
  };
}
