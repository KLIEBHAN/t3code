/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { latestExchange, turnItemMessages } from "@t3tools/client-runtime/state/draft-completion";
import { type InboxOpenRow, replyIsComposerCommand } from "@t3tools/client-runtime/state/needs-you";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { CheckIcon, ChevronDownIcon, CornerDownRightIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import {
  composerDraftHasNonPromptContent,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import { useMarkThreadVisited } from "../../hooks/useThreadActions";
import { newMessageId } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, startComposerTurn } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import ChatMarkdown from "../ChatMarkdown";
import { useFreshSessionArmed } from "../chat/freshSessionArms";
import { useQuickReplySuggestions } from "../chat/useQuickReplySuggestions";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { ScrollArea } from "../ui/scroll-area";
import { AnswerField } from "./AnswerField";
import { useThreadCompletionModel } from "./useThreadCompletionModel";

/** A finished thread. Its answer and the suggested replies load when it is opened. */
export function FinishedThread({
  thread,
  threadRef,
  cwd,
  heading,
  actions,
  open,
  focus,
  advancing,
  onOpenChange,
  onOpenThread,
}: {
  thread: EnvironmentThreadShell;
  threadRef: ScopedThreadRef;
  cwd: string | undefined;
  heading: ReactNode;
  actions: ReactNode;
  open: boolean;
  focus: ReturnType<typeof useInboxFocus>;
  advancing: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenThread: () => void;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className="flex items-center gap-1 pe-3 hover:bg-accent has-data-panel-open:bg-accent">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-2 ps-4 pe-1 py-3 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          {heading}
          <ChevronDownIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out motion-reduce:transition-none group-data-panel-open:rotate-180"
          />
        </CollapsibleTrigger>
        {actions}
      </div>
      <CollapsiblePanel animate={!advancing}>
        <FinishedAnswer
          thread={thread}
          threadRef={threadRef}
          cwd={cwd}
          focus={focus}
          onOpenThread={onOpenThread}
        />
      </CollapsiblePanel>
    </Collapsible>
  );
}

export const SECOND_CLICK_MS = 400;

/** A long answer opens at its end, where the agent says what it needs next. */
const showEnd = (answer: HTMLElement | null) => {
  const viewport = answer?.parentElement;
  if (viewport) viewport.scrollTop = viewport.scrollHeight;
};

/** Only a local action can hand typing to its immediate successor. */
export function useInboxFocus({ open, jumpedTo, keys }: InboxOpenRow) {
  const pending = useRef<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore DOM focus once the old card has taken its field out of the document
  useLayoutEffect(() => {
    if (pending.current === null || pending.current === open) return;
    const previous = pending.current;
    pending.current = null;
    const field = input.current;
    if (!field || !open || open !== jumpedTo || keys.includes(previous)) return;
    const { activeElement, body, defaultView } = field.ownerDocument;
    if (activeElement !== body && activeElement !== field.closest('[role="dialog"]')) return;
    if (!defaultView?.matchMedia("(pointer: coarse)").matches) field.focus({ preventScroll: true });
  }, [open, jumpedTo, keys]);
  return {
    input,
    handOff: () => {
      if (open) pending.current = open;
    },
    cancel: () => {
      if (pending.current === open) pending.current = null;
    },
  };
}

function FinishedAnswer({
  thread,
  focus,
  threadRef,
  cwd,
  onOpenThread,
}: {
  thread: EnvironmentThreadShell;
  focus: ReturnType<typeof useInboxFocus>;
  threadRef: ScopedThreadRef;
  cwd: string | undefined;
  onOpenThread: () => void;
}) {
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const startTurn = useAtomCommand(startComposerTurn, { reportFailure: false });
  const markVisited = useMarkThreadVisited();
  const [shownAt] = useState(Date.now);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(threadRef));
  const { lastAssistant } = latestExchange(turnItemMessages(items));
  const draft = useComposerThreadDraft(threadRef);
  const freshSession = useFreshSessionArmed(scopedThreadKey(threadRef));
  // The thread's composer applies these, so nothing sent from here would follow them.
  const settingsReason =
    draft.runtimeMode !== null && draft.runtimeMode !== thread.runtimeMode
      ? "Your draft changes the access mode. Open the thread to send it."
      : draft.modelSelectionExplicit === true &&
          draft.activeProvider !== null &&
          draft.activeProvider !== thread.modelSelection.instanceId
        ? "Your draft switches the provider. Open the thread to send it."
        : null;
  // It also uploads files and resolves context.
  const composerReason = freshSession
    ? "The next message starts a fresh session. Open the thread to write it."
    : composerDraftHasNonPromptContent(draft)
      ? "Your draft has attachments. Open the thread to send it."
      : settingsReason;
  const command = replyIsComposerCommand(draft.prompt);
  const canSendDraft =
    canOperate && !sending && composerReason === null && !command && draft.prompt.trim().length > 0;
  const replies = useQuickReplySuggestions({
    threadRef,
    // As in the composer: a fresh session cannot see what a reply refers to.
    enabled: !freshSession && settingsReason === null,
    isRunning: false,
    hasPendingFormalRequest: false,
    model: useThreadCompletionModel(threadRef),
  });

  const send = async (text: string, prompt?: string) => {
    if (sending || !canOperate) return;
    setSending(true);
    setError(null);
    focus.handOff();
    const sent = startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
      },
    });
    const { clearComposerContent, getComposerDraft, setPrompt } = useComposerDraftStore.getState();
    // As in the composer: the thread can be opened meanwhile and must not offer the text again.
    if (prompt !== undefined) clearComposerContent(threadRef, { keepSavedUntil: sent });
    const result = await sent;
    // The thread leaves the list once its new turn shows, so a sent row stays disabled.
    if (result._tag === "Success") return;
    focus.cancel();
    if (prompt !== undefined) {
      const later = getComposerDraft(threadRef)?.prompt ?? "";
      setPrompt(threadRef, later.trim() ? `${later}\n\n${prompt}` : prompt);
    }
    setSending(false);
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : "Could not send your reply.");
  };

  const sendDraft = () => {
    // The keys that sent the reply before must not send this one too.
    if (!canSendDraft || Date.now() - shownAt < SECOND_CLICK_MS) return;
    void send(draft.prompt.trim(), draft.prompt);
  };

  return (
    <form
      className="flex flex-col gap-3 p-4 motion-safe:animate-step-in"
      onSubmit={(event) => {
        event.preventDefault();
        sendDraft();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (!event.repeat) sendDraft();
      }}
      // It can take the place of the thread just dealt with, so a double click there must not
      // send or mark this one.
      onClickCapture={(event) => {
        if (Date.now() - shownAt >= SECOND_CLICK_MS) return;
        event.stopPropagation();
        // Otherwise the click still submits the form.
        event.preventDefault();
      }}
    >
      {lastAssistant === undefined ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <ScrollArea
          className="max-h-64 sm:max-h-[clamp(16rem,45dvh,32rem)] sm:in-data-[inbox-size=compact]:max-h-64 sm:in-data-[inbox-size=large]:max-h-[clamp(16rem,55dvh,42rem)] sm:in-data-[inbox-size=max]:max-h-[clamp(16rem,65dvh,60rem)]"
          scrollFade
          chainVerticalScroll
        >
          <div ref={showEnd} className="px-1">
            <ChatMarkdown text={lastAssistant} cwd={cwd} threadRef={threadRef} />
          </div>
        </ScrollArea>
      )}
      {replies.loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading suggested replies…
        </p>
      ) : null}
      {replies.options.length === 0 ? null : (
        <div role="group" aria-label="Suggested replies" className="-mx-2 flex flex-col">
          {replies.options.map((option) => (
            <button
              key={option.id}
              type="button"
              disabled={sending || !canOperate}
              onClick={() => void send(option.prompt)}
              className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-64"
            >
              <CornerDownRightIcon
                aria-hidden
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 wrap-anywhere" dir={textDirection(option.prompt)}>
                {option.prompt}
              </span>
              {option.recommended ? <Badge variant="info">Recommended</Badge> : null}
            </button>
          ))}
        </div>
      )}
      {composerReason === null ? (
        <AnswerField
          inputRef={focus.input}
          threadRef={threadRef}
          targetKey={scopedThreadKey(threadRef)}
          disabled={sending || !canOperate}
          value={draft.prompt}
          onChange={(prompt) => useComposerDraftStore.getState().setPrompt(threadRef, prompt)}
        />
      ) : null}
      {composerReason !== null || command ? (
        <p className="text-sm text-muted-foreground">
          {composerReason ?? "Open the thread to run this command."}
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={sending}
          onClick={() => {
            const completedAt = thread.latestRun?.completedAt;
            if (!completedAt) return;
            focus.handOff();
            markVisited(threadRef, completedAt);
          }}
        >
          <CheckIcon />
          Mark as read
        </Button>
        <Button type="button" variant="outline" onClick={onOpenThread}>
          Open thread
        </Button>
        <Button type="submit" disabled={!canSendDraft}>
          {sending ? "Sending…" : "Send reply"}
        </Button>
      </div>
    </form>
  );
}
