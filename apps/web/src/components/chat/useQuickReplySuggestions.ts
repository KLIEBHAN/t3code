// Fork: fetches and caches clickable autocomplete reply suggestions for settled thread turns.
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  draftCompletionContext,
  type DraftCompletionModel,
  draftCompletionModelFields,
  draftCompletionModelKey,
  latestExchange,
  turnItemMessages,
} from "@t3tools/client-runtime/state/draft-completion";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { DRAFT_COMPLETION_MAX_ALTERNATIVES } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useServerConfigs } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  extractAssistantPromptHeadline,
  formatQuickReplyOptions,
  type QuickReplyOption,
} from "./quickReplySuggestions";

export interface UseQuickReplySuggestionsResult {
  readonly scopeKey: string | null;
  readonly headline: string | null;
  readonly options: ReadonlyArray<QuickReplyOption>;
  readonly loading: boolean;
  readonly refresh: () => void;
  readonly dismiss: () => void;
  readonly dismissed: boolean;
}

const EMPTY_TURN_ITEMS_ATOM = Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>([]);
const EMPTY_OPTIONS: ReadonlyArray<QuickReplyOption> = [];
const QUICK_REPLY_CACHE_MAX = 64;
const DISMISSED_SCOPES_MAX = 128;

// Client-side LRU cache keyed by thread, latest exchange, model, and thinking so switching back
// renders in 0ms. Exposed via a version counter so React Compiler never holds stale map lookups.
const quickReplyCache = new Map<string, ReadonlyArray<string>>();
const inFlightRequests = new Map<string, Promise<ReadonlyArray<string> | null>>();
const cacheGenerations = new Map<string, number>();
let cacheVersion = 0;
const cacheListeners = new Set<() => void>();
const subscribeCache = (listener: () => void) => {
  cacheListeners.add(listener);
  return () => cacheListeners.delete(listener);
};
const readCacheVersion = () => cacheVersion;
const notifyCacheChange = () => {
  cacheVersion += 1;
  for (const listener of cacheListeners) listener();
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
  notifyCacheChange();
}

function deleteQuickReplyCache(key: string): void {
  if (quickReplyCache.delete(key)) {
    notifyCacheChange();
  }
}

// Dismissed scopes live module-wide (mirroring usePromptSuggestion) so switching threads or
// remounting the composer does not reopen a dismissed suggestion drawer for the same turn.
let dismissedScopes: ReadonlySet<string> = new Set();
const dismissedListeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  dismissedListeners.add(listener);
  return () => dismissedListeners.delete(listener);
};
const readDismissed = () => dismissedScopes;

function addDismissedScope(scopeKey: string): void {
  const next = new Set(dismissedScopes);
  next.delete(scopeKey);
  next.add(scopeKey);
  if (next.size > DISMISSED_SCOPES_MAX) {
    const oldest = next.values().next().value;
    if (oldest !== undefined) next.delete(oldest);
  }
  dismissedScopes = next;
  for (const listener of dismissedListeners) listener();
}

/**
 * Generates up to 3 clickable autocomplete reply suggestions and an optional closing-question
 * headline for a settled thread turn. Respects Labs model and thinking settings and falls back
 * to a native next-prompt suggestion when draft completion returns nothing.
 */
export function useQuickReplySuggestions(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly enabled: boolean;
  readonly isRunning: boolean;
  readonly hasPendingFormalRequest: boolean;
  /** Pi model to ask; undefined leaves it to the server default (or Labs setting when omitted). */
  readonly model?: DraftCompletionModel | undefined;
  /** Optional native prompt suggestion used only if completeDraft settles without results. */
  readonly fallbackSuggestion?: string | null | undefined;
}): UseQuickReplySuggestionsResult {
  const {
    threadRef,
    enabled,
    isRunning,
    hasPendingFormalRequest,
    model: requestedModel,
    fallbackSuggestion,
  } = input;
  const completeDraft = useAtomCommand(serverEnvironment.completeDraft, {
    reportFailure: false,
    reportDefect: false,
  });

  // Subscribe to turn items only while settled and eligible so token streaming never triggers re-renders.
  const subscribeToItems = threadRef !== null && enabled && !isRunning && !hasPendingFormalRequest;
  const turnItems = useAtomValue(
    subscribeToItems
      ? environmentThreadDetails.visibleTurnItemsAtom(threadRef)
      : EMPTY_TURN_ITEMS_ATOM,
  );
  const serverConfigs = useServerConfigs();
  const environmentId = threadRef?.environmentId ?? null;
  const serverSettings =
    environmentId !== null ? serverConfigs.get(environmentId)?.settings : undefined;
  const serverAllowsSuggestions = serverSettings?.promptSuggestionsEnabled === true;

  const configuredModel = serverSettings?.draftCompletionModel?.trim() ?? "";
  const configuredInstance = serverSettings?.draftCompletionInstanceId?.trim() ?? "";
  const model: DraftCompletionModel | undefined =
    requestedModel !== undefined
      ? requestedModel
      : configuredModel !== "" && configuredInstance !== ""
        ? { instanceId: configuredInstance, model: configuredModel }
        : undefined;
  const modelKey = draftCompletionModelKey(model);
  const thinkingKey = serverSettings?.draftCompletionThinking ?? "off";

  const messages = turnItemMessages(turnItems);
  const lastAssistantMessage = messages.findLast(
    (message) => message.role === "assistant" && !message.streaming,
  );
  const exchange = latestExchange(messages);
  const lastAssistant = exchange.lastAssistant?.trim() ?? "";
  const headline = lastAssistant.length > 0 ? extractAssistantPromptHeadline(lastAssistant) : null;

  const threadKey = threadRef !== null ? scopedThreadKey(threadRef) : null;
  const exchangeKey =
    lastAssistant.length > 0
      ? `${lastAssistantMessage?.runId ?? ""}:${lastAssistant.length}:${lastAssistant.slice(0, 64)}:${lastAssistant.slice(-64)}:${exchange.lastUser?.length ?? 0}:${exchange.earlier.length}`
      : null;
  const scopeKey =
    threadKey !== null && exchangeKey !== null ? `${threadKey}\u0000${exchangeKey}` : null;
  const cacheKey = scopeKey !== null ? `${scopeKey}\u0000${modelKey}\u0000${thinkingKey}` : null;

  const currentCacheVersion = useSyncExternalStore(subscribeCache, readCacheVersion);
  const dismissedScopeSet = useSyncExternalStore(subscribeDismissed, readDismissed);
  const [refreshState, setRefreshState] = useState<{
    readonly cacheKey: string;
    readonly nonce: number;
  } | null>(null);
  const [resolved, setResolved] = useState<{
    readonly cacheKey: string;
    readonly requestKey: string;
    readonly completions: ReadonlyArray<string>;
  } | null>(null);
  const [failedRequestKey, setFailedRequestKey] = useState<string | null>(null);
  const latestRequestRef = useRef(0);

  const dismissed = scopeKey !== null && dismissedScopeSet.has(scopeKey);
  const active =
    subscribeToItems &&
    serverAllowsSuggestions &&
    environmentId !== null &&
    cacheKey !== null &&
    !dismissed;
  const refreshNonce =
    refreshState !== null && refreshState.cacheKey === cacheKey ? refreshState.nonce : 0;
  const requestKey = active && cacheKey !== null ? `${cacheKey}\u0000${refreshNonce}` : null;
  const isFreshRefresh = refreshNonce > 0;

  const cached = !isFreshRefresh ? readQuickReplyCache(cacheKey, currentCacheVersion) : undefined;
  const resolvedForCurrentRequest =
    resolved !== null && resolved.requestKey === requestKey ? resolved.completions : null;
  const resolvedForCurrentCache =
    resolved !== null && resolved.cacheKey === cacheKey ? resolved.completions : null;
  const completionsForDisplay =
    !active || cacheKey === null
      ? null
      : (resolvedForCurrentRequest ?? cached ?? resolvedForCurrentCache);
  const requestSatisfied =
    cached !== undefined || resolvedForCurrentRequest !== null || failedRequestKey === requestKey;
  const loading = active && requestKey !== null && !requestSatisfied;

  const trimmedFallback = fallbackSuggestion?.trim() ?? "";
  const formattedCompletions =
    completionsForDisplay !== null ? formatQuickReplyOptions(completionsForDisplay) : EMPTY_OPTIONS;
  const options =
    formattedCompletions.length > 0
      ? formattedCompletions
      : active && requestSatisfied && trimmedFallback.length > 0
        ? formatQuickReplyOptions([trimmedFallback])
        : EMPTY_OPTIONS;

  const fetchCompletions = useStableCallback(
    (targetEnvironmentId: EnvironmentId, fresh: boolean): Promise<ReadonlyArray<string> | null> =>
      completeDraft({
        environmentId: targetEnvironmentId,
        input: {
          draft: "",
          alternatives: DRAFT_COMPLETION_MAX_ALTERNATIVES,
          // DraftCompletion.complete requires manual: true to predict whole prompts for an empty draft.
          manual: true,
          ...(fresh ? { fresh: true } : {}),
          context: draftCompletionContext(exchange),
          ...draftCompletionModelFields(model),
        },
      }).then((result) => (result._tag === "Success" ? result.value.completions : null)),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches quick-reply suggestions when the settled thread exchange, model, thinking level, or refresh nonce changes
  useEffect(() => {
    const seq = ++latestRequestRef.current;
    if (!active || environmentId === null || cacheKey === null || requestKey === null) return;
    if (!isFreshRefresh && quickReplyCache.has(cacheKey)) return;

    let pending = isFreshRefresh ? undefined : inFlightRequests.get(cacheKey);
    if (pending === undefined) {
      const generation = (cacheGenerations.get(cacheKey) ?? 0) + 1;
      cacheGenerations.set(cacheKey, generation);
      const requestPromise = fetchCompletions(environmentId, isFreshRefresh);
      const settled = requestPromise.then((completions) => {
        // Never cache empty replies (cold-start timeouts return [] as Success) and ignore stale generations.
        if (
          completions !== null &&
          completions.length > 0 &&
          cacheGenerations.get(cacheKey) === generation
        ) {
          writeQuickReplyCache(cacheKey, completions);
        }
        return completions;
      });
      inFlightRequests.set(cacheKey, settled);
      void settled.then(() => {
        if (inFlightRequests.get(cacheKey) === settled) {
          inFlightRequests.delete(cacheKey);
        }
      });
      pending = settled;
    }

    void pending.then((completions) => {
      if (seq !== latestRequestRef.current) return;
      if (completions === null) {
        setFailedRequestKey(requestKey);
        return;
      }
      setResolved({ cacheKey, requestKey, completions });
    });
  }, [active, cacheKey, environmentId, fetchCompletions, isFreshRefresh, requestKey]);

  const refresh = useStableCallback(() => {
    if (!active || cacheKey === null) return;
    const previousDisplayed = quickReplyCache.get(cacheKey) ?? resolvedForCurrentCache;
    if (previousDisplayed !== null && previousDisplayed !== undefined && requestKey !== null) {
      setResolved({ cacheKey, requestKey, completions: previousDisplayed });
    }
    deleteQuickReplyCache(cacheKey);
    inFlightRequests.delete(cacheKey);
    setFailedRequestKey(null);
    setRefreshState((current) => ({
      cacheKey,
      nonce: current !== null && current.cacheKey === cacheKey ? current.nonce + 1 : 1,
    }));
  });

  const dismiss = useStableCallback(() => {
    if (scopeKey === null) return;
    latestRequestRef.current += 1;
    addDismissedScope(scopeKey);
  });

  return {
    scopeKey: active ? scopeKey : null,
    headline: active ? headline : null,
    options,
    loading,
    refresh,
    dismiss,
    dismissed,
  };
}
