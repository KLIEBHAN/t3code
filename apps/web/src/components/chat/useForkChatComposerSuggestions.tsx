import { announcedRun } from "@t3tools/client-runtime/state/thread-activity-announcement";
import type {
  EnvironmentId,
  OrchestrationV2Run,
  ProviderDriverKind,
  ProviderInstanceId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useRef, useState, type ReactNode } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useServerConfigs } from "../../state/entities";
import { ComposerQuickReplyBanner } from "./QuickReplySuggestionsCard";
import {
  draftCompletionContext,
  latestExchange,
  readThreadMessages,
  useDraftCompletion,
} from "./useDraftCompletion";
import { useSuggestionAlternatives } from "./useSuggestionAlternatives";

export interface ForkChatComposerCallbacks {
  readonly onPromptChanged: (nextPrompt: string) => void;
  readonly onSend: () => void;
}

export interface ForkChatComposerSuggestionsInput {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly routeKind: string;
  readonly activeThreadId: ThreadId | null;
  readonly activeThreadLatestRun: Parameters<typeof announcedRun>[0];
  readonly activeThreadRuns: ReadonlyArray<OrchestrationV2Run>;
  readonly composerDraftTargetKey: string;
  readonly prompt: string;
  readonly readPrompt: () => string;
  readonly phase: string;
  readonly composerAllowsSuggestions: boolean;
  readonly promptSuggestion: string | null;
  readonly dismissPromptSuggestion: () => void;
  readonly selectedProvider: ProviderDriverKind;
  readonly selectedModel: string;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly hasPendingUserInputs: boolean;
  readonly hiddenThread: boolean;
  readonly isEditingQueuedMessage: boolean;
  readonly composerSendHeld: boolean;
  readonly isComposerCollapsedMobile: boolean;
  readonly canOperateThread: boolean;
  readonly voiceInputActive: boolean;
  readonly applyPromptReplacement: (start: number, end: number, text: string) => boolean;
  readonly dispatchQuickReplyPrompt: (text: string) => boolean;
  readonly focusComposer: () => void;
}

export interface ForkChatComposerSuggestionsResult {
  readonly callbacks: ForkChatComposerCallbacks;
  readonly composerSuggestion: string | null;
  readonly placeholderSuggestion: string | null;
  readonly ghostLoading: boolean;
  readonly resolvePlaceholder: (fallback: string) => string;
  readonly commandKeyProps: {
    readonly promptSuggestion: string | null;
    readonly dismissPromptSuggestion: () => void;
    readonly cycleSuggestion: (direction: 1 | -1) => boolean;
    readonly suggestionPending: boolean;
    readonly regenerateSuggestion: () => boolean;
  };
  readonly handleUnhandledKey: (
    key: string,
    event: { readonly isComposing: boolean; readonly keyCode: number },
  ) => boolean;
  readonly banner: ReactNode;
}

export function useForkChatComposerSuggestions(
  input: ForkChatComposerSuggestionsInput,
): ForkChatComposerSuggestionsResult {
  const [quickReplyDraft, setQuickReplyDraft] = useState<{
    readonly targetKey: string;
    readonly text: string;
  } | null>(null);
  const dismissQuickReplyBannerRef = useRef<(() => void) | null>(null);

  const composerOffersSuggestions = input.phase !== "running" && input.composerAllowsSuggestions;
  const offeredPromptSuggestion = composerOffersSuggestions ? input.promptSuggestion : null;

  const serverSettings = useServerConfigs().get(input.environmentId)?.settings;
  const promptSuggestionsEnabled = serverSettings?.promptSuggestionsEnabled === true;
  const configuredDraftModel = serverSettings?.draftCompletionModel?.trim() ?? "";
  const configuredDraftInstance = serverSettings?.draftCompletionInstanceId?.trim() ?? "";
  const draftCompletionModel =
    configuredDraftModel !== "" && configuredDraftInstance !== ""
      ? { instanceId: configuredDraftInstance, model: configuredDraftModel }
      : String(input.selectedProvider) === "pi" && input.selectedModel.includes("/")
        ? { instanceId: String(input.selectedInstanceId), model: input.selectedModel }
        : undefined;

  const readDraftCompletionContext = () => {
    return draftCompletionContext(latestExchange(readThreadMessages(input.routeThreadRef)));
  };

  const isPromptFilledByQuickReply =
    quickReplyDraft !== null &&
    quickReplyDraft.targetKey === input.composerDraftTargetKey &&
    input.prompt === quickReplyDraft.text;
  const nextPromptGhost =
    offeredPromptSuggestion !== null && offeredPromptSuggestion.startsWith(input.prompt)
      ? offeredPromptSuggestion
      : null;

  const draftCompletion = useDraftCompletion({
    environmentId: input.environmentId,
    targetKey: input.composerDraftTargetKey,
    draft: input.prompt,
    enabled:
      promptSuggestionsEnabled &&
      composerOffersSuggestions &&
      nextPromptGhost === null &&
      !isPromptFilledByQuickReply,
    model: draftCompletionModel,
    readContext: readDraftCompletionContext,
  });

  const suggestionAlternatives = useSuggestionAlternatives({
    environmentId: input.environmentId,
    targetKey: input.composerDraftTargetKey,
    draft: input.prompt,
    enabled: promptSuggestionsEnabled && input.composerAllowsSuggestions,
    model: draftCompletionModel,
    readContext: readDraftCompletionContext,
  });

  const callbacks: ForkChatComposerCallbacks = {
    onPromptChanged: (nextPrompt: string) => {
      setQuickReplyDraft((current) =>
        current !== null && current.text !== nextPrompt ? null : current,
      );
    },
    onSend: () => {
      suggestionAlternatives.clear();
    },
  };

  const composerSuggestion = suggestionAlternatives.refreshing
    ? null
    : (suggestionAlternatives.suggestion ??
      nextPromptGhost ??
      (composerOffersSuggestions ? draftCompletion.suggestion : null));

  const dismissComposerSuggestion = () => {
    suggestionAlternatives.clear();
    if (nextPromptGhost !== null) input.dismissPromptSuggestion();
    else draftCompletion.dismiss();
  };

  const regenerateComposerSuggestion = () => {
    if (!promptSuggestionsEnabled || !input.composerAllowsSuggestions) return false;
    suggestionAlternatives.refresh(composerSuggestion ?? offeredPromptSuggestion);
    return true;
  };

  const cycleComposerSuggestion = (direction: 1 | -1) => {
    if (!promptSuggestionsEnabled || !input.composerAllowsSuggestions) return false;
    suggestionAlternatives.cycle(direction, composerSuggestion);
    return true;
  };

  const placeholderSuggestion = suggestionAlternatives.refreshing
    ? null
    : ((input.prompt.length === 0 ? composerSuggestion : null) ?? offeredPromptSuggestion);

  const latestAnnouncedRun = announcedRun(input.activeThreadLatestRun, input.activeThreadRuns);
  const showQuickReplyBanner =
    input.routeKind !== "draft" &&
    input.activeThreadId !== null &&
    promptSuggestionsEnabled &&
    composerOffersSuggestions &&
    input.phase !== "connecting" &&
    latestAnnouncedRun?.status === "completed" &&
    !input.hasPendingUserInputs &&
    !input.hiddenThread &&
    !input.isEditingQueuedMessage &&
    !input.composerSendHeld &&
    (input.prompt.trim().length === 0 || isPromptFilledByQuickReply) &&
    !input.isComposerCollapsedMobile &&
    input.canOperateThread;

  const handleFillQuickReplyDraftStable = useStableCallback((text: string) => {
    if (input.applyPromptReplacement(0, input.readPrompt().length, text)) {
      setQuickReplyDraft({ targetKey: input.composerDraftTargetKey, text });
    }
  });

  const handleSendQuickReplyStable = useStableCallback((text: string) => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    setQuickReplyDraft(null);
    const didDispatch = input.dispatchQuickReplyPrompt(trimmed);
    if (!didDispatch && !input.voiceInputActive) {
      input.applyPromptReplacement(0, input.readPrompt().length, trimmed);
    }
  });

  const handleDismissQuickReplyBannerStable = useStableCallback(() => {
    setQuickReplyDraft(null);
  });

  const handleRegisterQuickReplyDismissStable = useStableCallback(
    (dismiss: (() => void) | null) => {
      dismissQuickReplyBannerRef.current = dismiss;
    },
  );

  const handleRestoreQuickReplyFocusStable = useStableCallback(input.focusComposer);

  const handleUnhandledKey = (
    key: string,
    event: { readonly isComposing: boolean; readonly keyCode: number },
  ) => {
    if (
      key === "Escape" &&
      !event.isComposing &&
      event.keyCode !== 229 &&
      showQuickReplyBanner &&
      dismissQuickReplyBannerRef.current !== null
    ) {
      dismissQuickReplyBannerRef.current();
      return true;
    }
    return false;
  };

  const resolvePlaceholder = (fallback: string) =>
    suggestionAlternatives.pending && input.prompt.length === 0
      ? "Loading suggestions…"
      : (placeholderSuggestion ?? fallback);

  const banner = showQuickReplyBanner ? (
    <ComposerQuickReplyBanner
      threadRef={input.routeThreadRef}
      model={draftCompletionModel}
      fallbackSuggestion={offeredPromptSuggestion}
      activePrompt={isPromptFilledByQuickReply ? quickReplyDraft.text : null}
      onSendReply={handleSendQuickReplyStable}
      onFillDraft={handleFillQuickReplyDraftStable}
      onDismiss={handleDismissQuickReplyBannerStable}
      onRegisterDismiss={handleRegisterQuickReplyDismissStable}
      onRestoreFocus={handleRestoreQuickReplyFocusStable}
    />
  ) : null;

  return {
    callbacks,
    composerSuggestion,
    placeholderSuggestion,
    ghostLoading: suggestionAlternatives.pending,
    resolvePlaceholder,
    commandKeyProps: {
      promptSuggestion: composerSuggestion,
      dismissPromptSuggestion: dismissComposerSuggestion,
      cycleSuggestion: cycleComposerSuggestion,
      suggestionPending: suggestionAlternatives.pending,
      regenerateSuggestion: regenerateComposerSuggestion,
    },
    handleUnhandledKey,
    banner,
  };
}
