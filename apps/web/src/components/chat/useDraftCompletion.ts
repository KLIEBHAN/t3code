// Fork: completion of the composer draft as the user types (server.completeDraft).
import {
  type DraftCompletionContext,
  type DraftCompletionModel,
  draftCompletionModelFields,
  draftCompletionModelKey,
  turnItemMessages,
} from "@t3tools/client-runtime/state/draft-completion";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Pause after the last keystroke before the draft is sent. */
const DEBOUNCE_MS = 350;

/**
 * The thread's messages with their text, read once per request. The composer's timeline
 * entries leave assistant text out, so they cannot supply it.
 */
export const readThreadMessages = (ref: ScopedThreadRef) =>
  turnItemMessages(appAtomRegistry.get(environmentThreadDetails.visibleTurnItemsAtom(ref)));

/**
 * Completes `draft` once typing pauses; returns the completed prompt for the ghost text, or null.
 * A change of `targetKey` (the composer's thread or draft) drops pending and shown completions.
 * `readContext` runs only per request; `dismiss` hides the completion until the draft changes.
 * With `whenEmpty`, an empty draft gets a whole suggestion instead of none.
 */
export function useDraftCompletion(input: {
  readonly environmentId: EnvironmentId | null;
  readonly targetKey: string;
  readonly draft: string;
  readonly enabled: boolean;
  readonly whenEmpty?: boolean;
  /** Pi model to ask; undefined leaves it to the server. */
  readonly model?: DraftCompletionModel | undefined;
  readonly readContext: () => DraftCompletionContext;
}): { readonly suggestion: string | null; readonly dismiss: () => void } {
  const { environmentId, targetKey, draft, enabled, model } = input;
  const completeDraft = useAtomCommand(serverEnvironment.completeDraft, {
    reportFailure: false,
    reportDefect: false,
  });
  const [answered, setAnswered] = useState<{
    readonly targetKey: string;
    readonly modelKey: string;
    readonly text: string;
  } | null>(null);
  const modelKey = draftCompletionModelKey(model);
  const latestRequest = useRef(0);
  const active =
    enabled &&
    environmentId !== null &&
    (draft.trim().length > 0 || (input.whenEmpty === true && draft.length === 0));
  const request = useStableCallback((target: EnvironmentId, text: string) =>
    completeDraft({
      environmentId: target,
      input: {
        draft: text,
        context: input.readContext(),
        // The server completes an empty draft only when asked for a whole prompt.
        ...(text.length === 0 ? { manual: true } : {}),
        ...draftCompletionModelFields(model),
      },
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces a network request for the typed draft
  useEffect(() => {
    const id = ++latestRequest.current;
    if (!active || environmentId === null) return;
    const timer = setTimeout(() => {
      void request(environmentId, draft).then((result) => {
        // A newer keystroke owns the ghost text now.
        if (id !== latestRequest.current) return;
        const completion = result._tag === "Success" ? result.value.completion : null;
        setAnswered(completion ? { targetKey, modelKey, text: draft + completion } : null);
      });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [active, draft, environmentId, modelKey, request, targetKey]);

  const dismiss = () => {
    latestRequest.current += 1;
    setAnswered(null);
  };
  const shown =
    active && answered?.targetKey === targetKey && answered.modelKey === modelKey
      ? answered.text
      : null;
  return { suggestion: shown, dismiss };
}
