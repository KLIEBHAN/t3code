/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  seedUserInputDraftAnswers,
  type ThreadPendingUserInput,
  type ThreadUserInputQuestion,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ReactNode, useId, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import {
  questionAttachmentDraftId,
  usePendingUserInputAnswers,
  useQuestionAttachmentPreparation,
} from "../../questionAttachments";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { cn, isMacPlatform } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Radio, RadioGroup } from "../ui/radio-group";
import { AnswerField } from "./AnswerField";

const NO_DRAFTS: Record<string, PendingUserInputDraftAnswer> = {};

/** A thread's question, answered in place. It shares its draft with the thread's own composer. */
export function QuestionCard({
  threadRef,
  request,
  cwd,
  embedded = false,
  children,
}: {
  threadRef: ScopedThreadRef;
  request: ThreadPendingUserInput;
  cwd: string | undefined;
  /** Render flat inside the Master-Detail pane instead of a standalone card. */
  embedded?: boolean;
  /** Names the thread. */
  children?: ReactNode;
}) {
  const { environmentId, threadId } = threadRef;
  const { requestId, questions } = request;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const dismiss = useAtomCommand(threadEnvironment.dismissUserInput, { reportFailure: false });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draftKey = userInputDraftKey(environmentId, threadId, requestId);
  const stored = usePendingUserInputAnswers((state) => state[draftKey]) ?? NO_DRAFTS;
  const drafts = seedUserInputDraftAnswers(questions, stored);
  const answers = buildPendingUserInputAnswers(questions, drafts);
  // Only the composer uploads attachments and resolves context chips. Sent from here, they would
  // be left out and then deleted with the draft.
  const attachmentDrafts = questions.map((question) =>
    questionAttachmentDraftId(environmentId, threadId, requestId, question.id),
  );
  const hasAttachments = useComposerDraftStore((store) =>
    attachmentDrafts.some((draftId) => {
      const draft = store.getComposerDraft(draftId);
      return draft !== null && draft.images.length + draft.files.length > 0;
    }),
  );
  const preparesAttachments = useQuestionAttachmentPreparation(({ counts }) =>
    attachmentDrafts.some((draftId) => (counts[draftId] ?? 0) > 0),
  );
  const needsComposer =
    hasAttachments ||
    preparesAttachments ||
    Object.values(drafts).some(
      ({ customAnswer }) => collectInlineContextIds(customAnswer ?? "").length > 0,
    );
  const locked = !canOperate || sending;
  const disabled = locked || needsComposer;

  const setDraft = (questionId: string, draft: PendingUserInputDraftAnswer) =>
    usePendingUserInputAnswers.setState((existing) => ({
      ...existing,
      [draftKey]: { ...existing[draftKey], [questionId]: draft },
    }));

  // A sent card stays disabled: it leaves the list once the server closes the request.
  const settle = async (command: Promise<Awaited<ReturnType<typeof dismiss>>>) => {
    setSending(true);
    setError(null);
    const result = await command;
    if (result._tag === "Success") return;
    setSending(false);
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : "Could not send your answer.");
  };

  const send = () => {
    if (disabled || answers === null) return;
    void settle(respond({ environmentId, input: { threadId, requestId, answers } }));
  };

  return (
    <form
      className={cn(
        "flex flex-col gap-4",
        !embedded && "rounded-xl border border-border bg-card p-4",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        send();
      }}
    >
      {children}
      {questions.map((question) => (
        <Question
          key={question.id}
          question={question}
          targetKey={`${draftKey}:${question.id}`}
          draft={drafts[question.id]}
          disabled={disabled}
          cwd={cwd}
          threadRef={threadRef}
          onChange={(draft) => setDraft(question.id, draft)}
        />
      ))}
      {needsComposer ? (
        <p className="text-sm text-muted-foreground">
          This answer has attachments. Open the thread to send it.
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {request.dismissible ? (
          <Button
            type="button"
            variant="ghost"
            disabled={locked}
            onClick={() => void settle(dismiss({ environmentId, input: { threadId, requestId } }))}
          >
            Dismiss
          </Button>
        ) : null}
        <Button type="submit" disabled={disabled || answers === null}>
          {sending ? "Sending…" : "Send answer"}
          {!sending ? (
            <span aria-hidden className="ms-0.5 text-xs opacity-75">
              {isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵"}
            </span>
          ) : null}
        </Button>
      </div>
    </form>
  );
}

function Question({
  question,
  targetKey,
  draft,
  disabled,
  cwd,
  threadRef,
  onChange,
}: {
  question: ThreadUserInputQuestion;
  targetKey: string;
  draft: PendingUserInputDraftAnswer | undefined;
  disabled: boolean;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  onChange: (draft: PendingUserInputDraftAnswer) => void;
}) {
  const id = useId();
  const options = question.options.map((option) => {
    const value = option.value ?? option.label;
    return { ...option, value, selected: isPendingUserInputOptionSelected(question, draft, value) };
  });
  const toggle = (value: string) =>
    onChange(togglePendingUserInputOptionSelection(question, draft, value));
  const rows = options.map((option) => (
    <label
      key={option.value}
      className={cn(
        "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors has-disabled:cursor-not-allowed",
        option.selected
          ? "border-primary/45 bg-primary/8"
          : "border-border bg-card hover:bg-accent/60",
      )}
      onDoubleClick={(event) => {
        if (!disabled && !question.multiSelect && option.selected) {
          event.currentTarget.form?.requestSubmit();
        }
      }}
    >
      <span className="flex h-5 items-center">
        {question.multiSelect ? (
          <Checkbox
            checked={option.selected}
            disabled={disabled}
            onCheckedChange={() => toggle(option.value)}
          />
        ) : (
          <Radio value={option.value} disabled={disabled} />
        )}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-sm font-medium" dir={textDirection(option.label)}>
          {option.label}
        </span>
        {option.description && option.description !== option.label ? (
          <span className="text-xs text-muted-foreground" dir={textDirection(option.description)}>
            {option.description}
          </span>
        ) : null}
      </span>
    </label>
  ));

  return (
    <div className="flex flex-col gap-2.5">
      <div id={id} className="wrap-anywhere text-sm">
        <ChatMarkdown text={question.question} cwd={cwd} threadRef={threadRef} lineBreaks />
      </div>
      {rows.length === 0 ? null : question.multiSelect ? (
        <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
          {rows}
        </div>
      ) : (
        <RadioGroup
          aria-labelledby={id}
          value={options.find((option) => option.selected)?.value ?? null}
          onValueChange={(value) => {
            if (typeof value === "string") toggle(value);
          }}
        >
          <div className="flex flex-col gap-1.5">{rows}</div>
        </RadioGroup>
      )}
      {question.allowCustomAnswer === false ? null : (
        <AnswerField
          threadRef={threadRef}
          question={question}
          targetKey={targetKey}
          disabled={disabled}
          value={draft?.customAnswer ?? ""}
          onChange={(value) => onChange(setPendingUserInputCustomAnswer(question, draft, value))}
        />
      )}
    </div>
  );
}
