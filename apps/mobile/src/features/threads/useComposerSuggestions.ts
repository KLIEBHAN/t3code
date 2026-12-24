// Fork: mobile hook combining settled quick-reply options, next-prompt suggestions, debounced draft completion, and alternatives.
import { useAtomValue } from "@effect/atom-react";
import {
  type CompletionQuestion,
  draftCompletionContext,
  draftCompletionModelFields,
  draftCompletionModelKey,
  latestExchange,
  questionCompletionContext,
  resolveDraftCompletionModel,
  type ThreadCompletionMessage,
  turnItemMessages,
} from "@t3tools/client-runtime/state/draft-completion";
import { announcedRun } from "@t3tools/client-runtime/state/thread-activity-announcement";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { DRAFT_COMPLETION_MAX_ALTERNATIVES } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Atom from "effect/reactivity/Atom";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { appAtomRegistry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import {
  composerSuggestionRemainder,
  extractAssistantPromptHeadline,
  formatQuickReplyOptions,
  formatSuggestionPreview,
  nextComposerSuggestionWord,
  offeredPromptSuggestion,
  quickReplyExchangeKey,
  type QuickReplyOption,
} from "./composerSuggestions";

const DEBOUNCE_MS = 350;
const NOTICE_DURATION_MS = 2_400;
const QUICK_REPLY_CACHE_MAX = 64;
const DISMISSED_QUICK_REPLY_SCOPES_MAX = 128;
const EMPTY_RUNS: ReadonlyArray<OrchestrationV2Run> = [];
const EMPTY_MESSAGES: ReadonlyArray<ThreadCompletionMessage> = [];
const EMPTY_QUICK_REPLIES: ReadonlyArray<QuickReplyOption> = [];
const EMPTY_TURN_ITEMS_ATOM = Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>([]);

// Dismissed next-prompt suggestions, keyed by environment and run, survive screen remounts.
let dismissedPromptKeys: ReadonlySet<string> = new Set();
const dismissedListeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  dismissedListeners.add(listener);
  return () => dismissedListeners.delete(listener);
};
const readDismissed = () => dismissedPromptKeys;
const promptDismissKey = (environmentId: EnvironmentId, runId: RunId) =>
  `${environmentId}\u0000${runId}`;

// Client-side quick-reply LRU cache keyed by thread, latest exchange, model, and thinking.
// Exposed via a version counter so React Compiler never holds stale map lookups across refreshes.
interface InFlightQuickReply {
  readonly requestKey: string;
  readonly promise: Promise<ReadonlyArray<string> | null>;
}
const quickReplyCache = new Map<string, ReadonlyArray<string>>();
const quickReplyInFlight = new Map<string, InFlightQuickReply>();
let quickReplyCacheVersion = 0;
const quickReplyCacheListeners = new Set<() => void>();
const subscribeQuickReplyCache = (listener: () => void) => {
  quickReplyCacheListeners.add(listener);
  return () => quickReplyCacheListeners.delete(listener);
};
const readQuickReplyCacheVersion = () => quickReplyCacheVersion;
const notifyQuickReplyCacheChange = () => {
  quickReplyCacheVersion += 1;
  for (const listener of quickReplyCacheListeners) listener();
};

function readQuickReplyCache(
  key: string | null,
  _version: number,
): ReadonlyArray<string> | undefined {
  return key === null ? undefined : quickReplyCache.get(key);
}

function writeQuickReplyCache(key: string, completions: ReadonlyArray<string>): void {
  quickReplyCache.delete(key);
  quickReplyCache.set(key, completions);
  if (quickReplyCache.size > QUICK_REPLY_CACHE_MAX) {
    const oldest = quickReplyCache.keys().next().value;
    if (oldest !== undefined) quickReplyCache.delete(oldest);
  }
  notifyQuickReplyCacheChange();
}

let dismissedQuickReplyScopes: ReadonlySet<string> = new Set();
const dismissedQuickReplyListeners = new Set<() => void>();
const subscribeDismissedQuickReplies = (listener: () => void) => {
  dismissedQuickReplyListeners.add(listener);
  return () => dismissedQuickReplyListeners.delete(listener);
};
const readDismissedQuickReplies = () => dismissedQuickReplyScopes;

function addDismissedQuickReplyScope(scopeKey: string): void {
  const next = new Set(dismissedQuickReplyScopes);
  next.delete(scopeKey);
  next.add(scopeKey);
  if (next.size > DISMISSED_QUICK_REPLY_SCOPES_MAX) {
    const oldest = next.values().next().value;
    if (oldest !== undefined) next.delete(oldest);
  }
  dismissedQuickReplyScopes = next;
  for (const listener of dismissedQuickReplyListeners) listener();
}

function removeDismissedQuickReplyScope(scopeKey: string): void {
  if (!dismissedQuickReplyScopes.has(scopeKey)) return;
  const next = new Set(dismissedQuickReplyScopes);
  next.delete(scopeKey);
  dismissedQuickReplyScopes = next;
  for (const listener of dismissedQuickReplyListeners) listener();
}

/** Test helper: resets module-scoped dismissed prompt keys and quick-reply caches. */
export function resetDismissedMobilePromptSuggestionsForTests(): void {
  dismissedPromptKeys = new Set();
  for (const listener of dismissedListeners) listener();
  quickReplyCache.clear();
  quickReplyInFlight.clear();
  notifyQuickReplyCacheChange();
  dismissedQuickReplyScopes = new Set();
  for (const listener of dismissedQuickReplyListeners) listener();
}

interface DraftAnswer {
  readonly draftKey: string;
  readonly completionKey: string;
  readonly text: string;
}

interface AlternativesState {
  readonly draftKey: string;
  readonly completionKey: string;
  readonly base: string;
  readonly prompts: ReadonlyArray<string>;
  readonly selected: string;
}

interface RequestScope {
  readonly draftKey: string;
  readonly completionKey: string;
  readonly base: string;
}

export type ComposerSuggestionNotice = "empty" | "error";

interface NoticeScope extends RequestScope {
  readonly kind: ComposerSuggestionNotice;
}

interface SuppressedDraft {
  readonly draftKey: string;
  readonly draft: string;
}

const continuingPrompts = (prompts: ReadonlyArray<string>, draft: string) =>
  prompts.filter((prompt) => prompt.length > draft.length && prompt.startsWith(draft));

export interface UseComposerSuggestionsInput {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadDetailRef: ScopedThreadRef | null;
  readonly latestRun: EnvironmentThreadShell["latestRun"];
  readonly draftKey: string;
  readonly draft: string;
  readonly serverConfig: ServerConfig | null;
  readonly selectedProviderDriver: string | null;
  readonly selectedModelSelection: ModelSelection;
  /** True when the composer can show suggestions at all (manual refresh also works mid-turn). */
  readonly allowsSuggestions: boolean;
  /** True when automatic suggestions (quick replies + next-prompt + debounced draft completion) may run. */
  readonly offersAutomaticSuggestions: boolean;
  /** The question `draft` answers; absent while it is a message. Quick replies are for messages. */
  readonly answering?: CompletionQuestion | undefined;
}

export interface ComposerSuggestionsState {
  readonly suggestion: string | null;
  readonly remainder: string | null;
  /** Present only when accepting one word leaves more suggestion text afterwards. */
  readonly nextWord: string | null;
  readonly pending: boolean;
  /** Transient feedback after a manual request returns nothing or fails; never set by automatic typing. */
  readonly notice: ComposerSuggestionNotice | null;
  /** True when a manual refresh trigger can be shown (enabled, allowed, and bar is closed). */
  readonly canTrigger: boolean;
  readonly alternativeIndex: number | null;
  readonly alternativeCount: number;
  readonly quickReplyScopeKey: string | null;
  readonly quickReplyHeadline: string | null;
  readonly quickReplies: ReadonlyArray<QuickReplyOption>;
  readonly quickRepliesLoading: boolean;
  readonly acceptAll: () => string | null;
  readonly acceptNextWord: () => string | null;
  readonly suppressDraft: (draftText: string) => void;
  readonly cycle: () => void;
  readonly refresh: () => void;
  readonly dismiss: () => void;
  readonly clear: () => void;
}

export function useComposerSuggestions(
  input: UseComposerSuggestionsInput,
): ComposerSuggestionsState {
  const {
    environmentId,
    threadId,
    threadDetailRef,
    latestRun,
    draftKey,
    draft,
    serverConfig,
    selectedProviderDriver,
    selectedModelSelection,
    allowsSuggestions,
    offersAutomaticSuggestions,
    answering,
  } = input;

  const serverSettings = serverConfig?.settings ?? null;
  const promptSuggestionsEnabled = serverSettings?.promptSuggestionsEnabled === true;
  const model = resolveDraftCompletionModel(serverSettings, {
    ...selectedModelSelection,
    driver: selectedProviderDriver,
  });
  const completionKey = `${draftCompletionModelKey(model)}\u0000${serverSettings?.draftCompletionThinking ?? "off"}`;
  const altScopeKey = `${environmentId}\u0000${draftKey}\u0000${completionKey}`;

  const quietStructure = useQuietThreadStructure(promptSuggestionsEnabled ? threadDetailRef : null);
  const runs = quietStructure?.projection.runs ?? EMPTY_RUNS;
  const { data: promptSuggestionData } = useEnvironmentQuery(
    promptSuggestionsEnabled &&
      threadDetailRef !== null &&
      latestRun != null &&
      answering === undefined
      ? orchestrationEnvironment.v2.promptSuggestion({
          environmentId,
          input: { threadId },
        })
      : null,
  );
  const dismissedKeys = useSyncExternalStore(subscribeDismissed, readDismissed);
  const offeredNextPrompt = offeredPromptSuggestion(promptSuggestionData, latestRun, runs);
  const rawNextPrompt =
    offeredNextPrompt &&
    !dismissedKeys.has(promptDismissKey(environmentId, offeredNextPrompt.runId))
      ? offeredNextPrompt.text
      : null;
  const automaticAllowed = allowsSuggestions && offersAutomaticSuggestions;
  const offeredPromptText = automaticAllowed && answering === undefined ? rawNextPrompt : null;

  const emptyDraft = draft.trim().length === 0;
  const settledRun = announcedRun(latestRun ?? null, runs);
  // Subscribe to turn items only while settled with an empty draft so token streaming never re-renders the composer.
  const subscribeToTurnItems =
    promptSuggestionsEnabled &&
    automaticAllowed &&
    emptyDraft &&
    answering === undefined &&
    threadDetailRef !== null &&
    settledRun?.status === "completed";
  const turnItems = useAtomValue(
    subscribeToTurnItems
      ? environmentThreadDetails.visibleTurnItemsAtom(threadDetailRef)
      : EMPTY_TURN_ITEMS_ATOM,
  );

  const quickReplyMessages = subscribeToTurnItems ? turnItemMessages(turnItems) : EMPTY_MESSAGES;
  const quickReplyExchange = latestExchange(quickReplyMessages);
  const quickReplyExchangeId = quickReplyExchangeKey(
    quickReplyMessages,
    quickReplyExchange,
    settledRun?.runId ?? null,
  );
  const quickReplyScopeKey =
    subscribeToTurnItems && quickReplyExchangeId !== null
      ? `${environmentId}\u0000${threadId}\u0000${quickReplyExchangeId}`
      : null;
  const quickReplyCacheKey =
    quickReplyScopeKey !== null ? `${quickReplyScopeKey}\u0000${completionKey}` : null;
  const quickReplyHeadline =
    quickReplyScopeKey !== null
      ? extractAssistantPromptHeadline(quickReplyExchange.lastAssistant)
      : null;
  // Once a settled exchange exists, quick replies own the empty draft (both open and dismissed)
  // so a late-arriving native promptSuggestion never reopens the bar behind a dismissed scope.
  const quickReplyOwnsEmptyDraft = quickReplyScopeKey !== null && emptyDraft;
  const nextPromptGhost =
    !quickReplyOwnsEmptyDraft &&
    offeredPromptText !== null &&
    composerSuggestionRemainder(draft, offeredPromptText) !== null
      ? offeredPromptText
      : null;

  const currentQuickReplyCacheVersion = useSyncExternalStore(
    subscribeQuickReplyCache,
    readQuickReplyCacheVersion,
  );
  const dismissedQuickReplySet = useSyncExternalStore(
    subscribeDismissedQuickReplies,
    readDismissedQuickReplies,
  );

  const completeDraft = useAtomCommand(serverEnvironment.completeDraft, {
    reportFailure: false,
    reportDefect: false,
  });

  const [draftAnswer, setDraftAnswer] = useState<DraftAnswer | null>(null);
  const [suppressedDraft, setSuppressedDraft] = useState<SuppressedDraft | null>(null);
  const [alternatives, setAlternatives] = useState<AlternativesState | null>(null);
  const [pendingFor, setPendingFor] = useState<RequestScope | null>(null);
  const [refreshFor, setRefreshFor] = useState<RequestScope | null>(null);
  const [noticeFor, setNoticeFor] = useState<NoticeScope | null>(null);
  const [quickReplyRefresh, setQuickReplyRefresh] = useState<{
    readonly cacheKey: string;
    readonly nonce: number;
  } | null>(null);
  const [quickReplyResolved, setQuickReplyResolved] = useState<{
    readonly cacheKey: string;
    readonly requestKey: string;
    readonly completions: ReadonlyArray<string>;
  } | null>(null);
  const [quickReplyFailedKey, setQuickReplyFailedKey] = useState<string | null>(null);

  const latestDraftRequestRef = useRef(0);
  const latestAltRequestRef = useRef(0);
  const latestQuickReplySeqRef = useRef(0);
  const altScopeKeyRef = useRef(altScopeKey);

  const quickReplyDismissed =
    quickReplyScopeKey !== null && dismissedQuickReplySet.has(quickReplyScopeKey);
  const quickReplyActive =
    subscribeToTurnItems && quickReplyCacheKey !== null && !quickReplyDismissed;
  const quickReplyRefreshNonce =
    quickReplyRefresh !== null && quickReplyRefresh.cacheKey === quickReplyCacheKey
      ? quickReplyRefresh.nonce
      : 0;
  const quickReplyRequestKey =
    quickReplyActive && quickReplyCacheKey !== null
      ? `${quickReplyCacheKey}\u0000${quickReplyRefreshNonce}`
      : null;
  const isFreshQuickReplyRefresh = quickReplyRefreshNonce > 0;

  const cachedQuickReplies = !isFreshQuickReplyRefresh
    ? readQuickReplyCache(quickReplyCacheKey, currentQuickReplyCacheVersion)
    : undefined;
  const resolvedCurrentQuickReply =
    quickReplyResolved !== null && quickReplyResolved.requestKey === quickReplyRequestKey
      ? quickReplyResolved.completions
      : null;
  const resolvedPriorQuickReply =
    quickReplyResolved !== null && quickReplyResolved.cacheKey === quickReplyCacheKey
      ? quickReplyResolved.completions
      : null;
  const quickReplyCompletions =
    !quickReplyActive || quickReplyCacheKey === null
      ? null
      : (resolvedCurrentQuickReply ?? cachedQuickReplies ?? resolvedPriorQuickReply);
  const quickReplyRequestSatisfied =
    cachedQuickReplies !== undefined ||
    resolvedCurrentQuickReply !== null ||
    quickReplyFailedKey === quickReplyRequestKey;
  const quickRepliesLoading =
    quickReplyActive && quickReplyRequestKey !== null && !quickReplyRequestSatisfied;

  const trimmedOfferedPrompt = offeredPromptText?.trim() ?? "";
  const formattedQuickReplies =
    quickReplyCompletions !== null
      ? formatQuickReplyOptions(quickReplyCompletions)
      : EMPTY_QUICK_REPLIES;
  const quickReplies =
    formattedQuickReplies.length > 0
      ? formattedQuickReplies
      : quickReplyActive && quickReplyRequestSatisfied && trimmedOfferedPrompt.length > 0
        ? formatQuickReplyOptions([trimmedOfferedPrompt])
        : EMPTY_QUICK_REPLIES;

  const readContext = () => {
    if (threadDetailRef === null) return {};
    const items = appAtomRegistry.get(
      environmentThreadDetails.visibleTurnItemsAtom(threadDetailRef),
    );
    const messages = turnItemMessages(items);
    return answering === undefined
      ? draftCompletionContext(latestExchange(messages))
      : questionCompletionContext(messages, answering);
  };

  // With options to pick, an empty answer already has its suggestions.
  const completesDraft =
    draft.trim().length > 0 ||
    (answering !== undefined && answering.options.length === 0 && draft.length === 0);

  const isDraftSuppressed =
    suppressedDraft !== null &&
    suppressedDraft.draftKey === draftKey &&
    suppressedDraft.draft === draft;

  const visibleAlternatives =
    promptSuggestionsEnabled &&
    allowsSuggestions &&
    alternatives !== null &&
    alternatives.draftKey === draftKey &&
    alternatives.completionKey === completionKey &&
    draft.startsWith(alternatives.base)
      ? continuingPrompts(alternatives.prompts, draft)
      : [];

  const activeAlternative =
    alternatives !== null && visibleAlternatives.includes(alternatives.selected)
      ? alternatives.selected
      : null;

  const pending =
    promptSuggestionsEnabled &&
    allowsSuggestions &&
    pendingFor !== null &&
    pendingFor.draftKey === draftKey &&
    pendingFor.completionKey === completionKey &&
    draft.startsWith(pendingFor.base);

  const refreshing =
    refreshFor !== null &&
    refreshFor.draftKey === draftKey &&
    refreshFor.completionKey === completionKey &&
    draft === refreshFor.base;

  const matchingDraftAnswer =
    promptSuggestionsEnabled &&
    automaticAllowed &&
    nextPromptGhost === null &&
    !isDraftSuppressed &&
    completesDraft &&
    draftAnswer !== null &&
    draftAnswer.draftKey === draftKey &&
    draftAnswer.completionKey === completionKey &&
    composerSuggestionRemainder(draft, draftAnswer.text) !== null
      ? draftAnswer.text
      : null;

  const autoDraftActive =
    promptSuggestionsEnabled &&
    automaticAllowed &&
    nextPromptGhost === null &&
    activeAlternative === null &&
    !pending &&
    !refreshing &&
    !isDraftSuppressed &&
    completesDraft &&
    matchingDraftAnswer === null;

  const requestDraftCompletion = useEffectEvent(
    (targetEnvironmentId: EnvironmentId, targetDraft: string) =>
      completeDraft({
        environmentId: targetEnvironmentId,
        input: {
          draft: targetDraft,
          context: readContext(),
          // The server completes an empty draft only when asked for a whole prompt.
          ...(targetDraft.length === 0 ? { manual: true } : {}),
          ...draftCompletionModelFields(model),
        },
      }),
  );

  const requestQuickReplies = useEffectEvent(
    (targetEnvironmentId: EnvironmentId, fresh: boolean): Promise<ReadonlyArray<string> | null> =>
      completeDraft({
        environmentId: targetEnvironmentId,
        input: {
          draft: "",
          alternatives: DRAFT_COMPLETION_MAX_ALTERNATIVES,
          // DraftCompletion.complete requires manual: true to predict whole prompts for an empty draft.
          manual: true,
          ...(fresh ? { fresh: true } : {}),
          context: draftCompletionContext(quickReplyExchange),
          ...draftCompletionModelFields(model),
        },
      }).then((result) => (result._tag === "Success" ? result.value.completions : null)),
  );

  const settleQuickReplyRequest = useEffectEvent(
    (
      targetCacheKey: string,
      targetRequestKey: string,
      fresh: boolean,
      completions: ReadonlyArray<string> | null,
    ) => {
      const priorCompletions =
        resolvedPriorQuickReply !== null && resolvedPriorQuickReply.length > 0
          ? resolvedPriorQuickReply
          : readQuickReplyCache(targetCacheKey, currentQuickReplyCacheVersion);
      const hasPriorChips =
        priorCompletions !== undefined && formatQuickReplyOptions(priorCompletions).length > 0;
      if (completions === null) {
        setQuickReplyFailedKey(targetRequestKey);
        if (fresh && !hasPriorChips && trimmedOfferedPrompt.length === 0) {
          setNoticeFor({ draftKey, completionKey, base: draft, kind: "error" });
        }
        return;
      }
      const formatted = formatQuickReplyOptions(completions);
      if (fresh && formatted.length === 0 && hasPriorChips) {
        // Keep previously valid chips visible rather than blanking them on a transient empty refresh.
        setQuickReplyFailedKey(targetRequestKey);
        return;
      }
      setQuickReplyResolved({
        cacheKey: targetCacheKey,
        requestKey: targetRequestKey,
        completions,
      });
      if (fresh && formatted.length > 0) {
        // Fresh result is now cached; clear the refresh marker so switching models/thinking and back hits cache.
        setQuickReplyRefresh((current) =>
          current !== null &&
          current.cacheKey === targetCacheKey &&
          `${current.cacheKey}\u0000${current.nonce}` === targetRequestKey
            ? null
            : current,
        );
      }
      if (fresh && formatted.length === 0 && trimmedOfferedPrompt.length === 0) {
        setNoticeFor({ draftKey, completionKey, base: draft, kind: "empty" });
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels in-flight manual requests and clears their pending scopes synchronously on commit when switching thread/model/thinking
  useLayoutEffect(() => {
    altScopeKeyRef.current = altScopeKey;
    return () => {
      latestAltRequestRef.current += 1;
      setPendingFor(null);
      setRefreshFor(null);
      setNoticeFor(null);
    };
  }, [altScopeKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-clears transient manual-trigger feedback notice after a short timeout
  useEffect(() => {
    if (noticeFor === null) return;
    const timer = setTimeout(() => setNoticeFor(null), NOTICE_DURATION_MS);
    return () => clearTimeout(timer);
  }, [noticeFor]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches quick-reply suggestions when the settled thread exchange, model, thinking level, or refresh nonce changes
  useEffect(() => {
    if (!quickReplyActive || quickReplyCacheKey === null || quickReplyRequestKey === null) {
      latestQuickReplySeqRef.current += 1;
      return;
    }
    if (quickReplyRequestSatisfied) return;

    const seq = ++latestQuickReplySeqRef.current;
    const existing = quickReplyInFlight.get(quickReplyCacheKey);
    let inFlight =
      existing !== undefined && existing.requestKey === quickReplyRequestKey
        ? existing.promise
        : undefined;
    if (inFlight === undefined) {
      let settled!: Promise<ReadonlyArray<string> | null>;
      settled = requestQuickReplies(environmentId, isFreshQuickReplyRefresh).then((completions) => {
        const currentEntry = quickReplyInFlight.get(quickReplyCacheKey);
        const isLatest = currentEntry?.promise === settled;
        // Never cache empty or punctuation-only replies and ignore superseded requests.
        if (isLatest && completions !== null && formatQuickReplyOptions(completions).length > 0) {
          writeQuickReplyCache(quickReplyCacheKey, completions);
        }
        if (isLatest) {
          quickReplyInFlight.delete(quickReplyCacheKey);
        }
        return completions;
      });
      quickReplyInFlight.set(quickReplyCacheKey, {
        requestKey: quickReplyRequestKey,
        promise: settled,
      });
      inFlight = settled;
    }

    void inFlight.then((completions) => {
      if (seq !== latestQuickReplySeqRef.current) return;
      settleQuickReplyRequest(
        quickReplyCacheKey,
        quickReplyRequestKey,
        isFreshQuickReplyRefresh,
        completions,
      );
    });

    return () => {
      latestQuickReplySeqRef.current += 1;
    };
  }, [
    environmentId,
    isFreshQuickReplyRefresh,
    quickReplyActive,
    quickReplyCacheKey,
    quickReplyRequestKey,
    quickReplyRequestSatisfied,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces a network completion request as the user pauses typing
  useEffect(() => {
    const requestId = ++latestDraftRequestRef.current;
    if (!autoDraftActive) return;
    const timer = setTimeout(() => {
      void requestDraftCompletion(environmentId, draft).then((result) => {
        if (requestId !== latestDraftRequestRef.current) return;
        const completion = result._tag === "Success" ? result.value.completion : null;
        setDraftAnswer(completion ? { draftKey, completionKey, text: draft + completion } : null);
      });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [autoDraftActive, completionKey, draft, draftKey, environmentId]);

  const suggestion = refreshing
    ? null
    : (activeAlternative ?? nextPromptGhost ?? matchingDraftAnswer);
  const remainder = composerSuggestionRemainder(draft, suggestion);
  const candidateWord = remainder === null ? null : nextComposerSuggestionWord(remainder);
  const nextWord =
    remainder !== null && candidateWord !== null && candidateWord.length < remainder.length
      ? candidateWord
      : null;

  const alternativeIndex =
    activeAlternative !== null && visibleAlternatives.length > 1
      ? visibleAlternatives.indexOf(activeAlternative)
      : null;
  const alternativeCount = alternativeIndex !== null ? visibleAlternatives.length : 0;

  const hasVisibleQuickReplies = emptyDraft && (quickReplies.length > 0 || quickRepliesLoading);
  const hasVisibleSuggestion =
    !hasVisibleQuickReplies && formatSuggestionPreview(draft, suggestion) !== null;

  const fetchAlternatives = (
    shown: string | null,
    fresh: boolean,
    stale: string | null,
    allowFreshFallback: boolean,
    hasFallbackSuggestion: boolean,
  ) => {
    const requestId = ++latestAltRequestRef.current;
    const scopeAtStart = altScopeKey;
    const asked = draft;
    setNoticeFor(null);
    setPendingFor({ draftKey, completionKey, base: asked });
    void completeDraft({
      environmentId,
      input: {
        draft: asked,
        context: readContext(),
        alternatives: DRAFT_COMPLETION_MAX_ALTERNATIVES,
        manual: true,
        ...(fresh ? { fresh: true } : {}),
        ...draftCompletionModelFields(model),
      },
    }).then((result) => {
      if (requestId !== latestAltRequestRef.current || altScopeKeyRef.current !== scopeAtStart) {
        return;
      }
      if (result._tag !== "Success") {
        setPendingFor(null);
        setRefreshFor(null);
        if (!hasFallbackSuggestion) {
          setSuppressedDraft({ draftKey, draft: asked });
          setNoticeFor({ draftKey, completionKey, base: asked, kind: "error" });
        }
        return;
      }
      const prompts = [
        ...new Set([
          ...(shown === null ? [] : [shown]),
          ...result.value.completions.map((completion) => asked + completion),
        ]),
      ];
      const choices = continuingPrompts(prompts, asked);
      // If cached alternatives gave nothing different from what is on screen, retry once past cache.
      if (allowFreshFallback && !fresh && shown !== null && choices.length <= 1) {
        fetchAlternatives(null, true, shown, false, hasFallbackSuggestion);
        return;
      }
      setPendingFor(null);
      setRefreshFor(null);
      if (choices.length === 0) {
        if (!hasFallbackSuggestion) {
          setSuppressedDraft({ draftKey, draft: asked });
          setNoticeFor({ draftKey, completionKey, base: asked, kind: "empty" });
        }
        return;
      }
      const selected =
        shown !== null && choices.length > 1
          ? (choices[1] ?? choices[0])
          : (choices.find((choice) => choice !== stale) ?? choices[0]);
      if (selected !== undefined) {
        setAlternatives({ draftKey, completionKey, base: asked, prompts, selected });
      }
    });
  };

  const clear = () => {
    latestDraftRequestRef.current += 1;
    latestAltRequestRef.current += 1;
    latestQuickReplySeqRef.current += 1;
    setDraftAnswer(null);
    setAlternatives(null);
    setPendingFor(null);
    setRefreshFor(null);
    setNoticeFor(null);
    setQuickReplyRefresh(null);
    setQuickReplyFailedKey(null);
  };

  const suppressDraft = (draftText: string) => {
    latestDraftRequestRef.current += 1;
    latestAltRequestRef.current += 1;
    setDraftAnswer(null);
    setAlternatives(null);
    setPendingFor(null);
    setRefreshFor(null);
    setNoticeFor(null);
    setSuppressedDraft({ draftKey, draft: draftText });
  };

  const dismissPromptSuggestion = () => {
    if (offeredNextPrompt === null) return;
    dismissedPromptKeys = new Set(dismissedPromptKeys).add(
      promptDismissKey(environmentId, offeredNextPrompt.runId),
    );
    for (const listener of dismissedListeners) listener();
  };

  const dismiss = () => {
    latestDraftRequestRef.current += 1;
    latestAltRequestRef.current += 1;
    setAlternatives(null);
    setPendingFor(null);
    setRefreshFor(null);
    setNoticeFor(null);
    setDraftAnswer(null);
    setSuppressedDraft({ draftKey, draft });
    if (quickReplyOwnsEmptyDraft) {
      latestQuickReplySeqRef.current += 1;
      addDismissedQuickReplyScope(quickReplyScopeKey);
      return;
    }
    if (nextPromptGhost !== null) dismissPromptSuggestion();
  };

  const cycle = () => {
    if (!promptSuggestionsEnabled || !allowsSuggestions) return;
    setSuppressedDraft(null);
    const shown = activeAlternative ?? suggestion;
    if (alternatives !== null && visibleAlternatives.length > 1) {
      const position = shown === null ? -1 : visibleAlternatives.indexOf(shown);
      const next = visibleAlternatives[(position + 1) % visibleAlternatives.length];
      if (next !== undefined) setAlternatives({ ...alternatives, selected: next });
      return;
    }
    fetchAlternatives(shown, false, shown, true, hasVisibleSuggestion);
  };

  const refresh = () => {
    if (!promptSuggestionsEnabled || !allowsSuggestions) return;
    if (
      quickReplyCacheKey !== null &&
      quickReplyScopeKey !== null &&
      emptyDraft &&
      automaticAllowed
    ) {
      removeDismissedQuickReplyScope(quickReplyScopeKey);
      setNoticeFor(null);
      setAlternatives(null);
      setPendingFor(null);
      setRefreshFor(null);
      const previousDisplayed = quickReplyCache.get(quickReplyCacheKey) ?? resolvedPriorQuickReply;
      if (
        previousDisplayed !== null &&
        previousDisplayed !== undefined &&
        quickReplyRequestKey !== null
      ) {
        setQuickReplyResolved({
          cacheKey: quickReplyCacheKey,
          requestKey: quickReplyRequestKey,
          completions: previousDisplayed,
        });
      }
      setQuickReplyFailedKey(null);
      setQuickReplyRefresh((current) => ({
        cacheKey: quickReplyCacheKey,
        nonce: current !== null && current.cacheKey === quickReplyCacheKey ? current.nonce + 1 : 1,
      }));
      return;
    }
    const stale = activeAlternative ?? suggestion ?? offeredPromptText;
    const hasUnderlyingSuggestion =
      formatSuggestionPreview(draft, nextPromptGhost ?? matchingDraftAnswer) !== null;
    setSuppressedDraft(null);
    setAlternatives(null);
    setRefreshFor({ draftKey, completionKey, base: draft });
    fetchAlternatives(null, true, stale, false, hasUnderlyingSuggestion);
  };

  const acceptAll = () => {
    if (suggestion === null) return null;
    const accepted = suggestion;
    const acceptedNextPrompt = activeAlternative === null && nextPromptGhost !== null;
    clear();
    setSuppressedDraft({ draftKey, draft: accepted });
    if (acceptedNextPrompt) dismissPromptSuggestion();
    return accepted;
  };

  const acceptNextWord = () => {
    if (nextWord === null) return null;
    return draft + nextWord;
  };

  const notice: ComposerSuggestionNotice | null =
    promptSuggestionsEnabled &&
    allowsSuggestions &&
    !pending &&
    !hasVisibleQuickReplies &&
    !hasVisibleSuggestion &&
    noticeFor !== null &&
    noticeFor.draftKey === draftKey &&
    noticeFor.completionKey === completionKey &&
    draft === noticeFor.base
      ? noticeFor.kind
      : null;

  const canTrigger =
    promptSuggestionsEnabled &&
    allowsSuggestions &&
    !pending &&
    notice === null &&
    !hasVisibleQuickReplies &&
    !hasVisibleSuggestion;

  return {
    suggestion,
    remainder,
    nextWord,
    pending,
    notice,
    canTrigger,
    alternativeIndex,
    alternativeCount,
    quickReplyScopeKey: quickReplyActive ? quickReplyScopeKey : null,
    quickReplyHeadline: quickReplyActive ? quickReplyHeadline : null,
    quickReplies,
    quickRepliesLoading,
    acceptAll,
    acceptNextWord,
    suppressDraft,
    cycle,
    refresh,
    dismiss,
    clear,
  };
}
