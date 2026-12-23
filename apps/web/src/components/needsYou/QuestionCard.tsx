/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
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
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { type ReactNode, useId, useState } from "react";

import { usePendingUserInputAnswers } from "../../questionAttachments";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";

const NO_DRAFTS: Record<string, PendingUserInputDraftAnswer> = {};

/** A thread's question, answered in place. It shares its draft with the thread's own composer. */
export function QuestionCard({
  threadRef,
  request,
  cwd,
  children,
}: {
  threadRef: ScopedThreadRef;
  request: ThreadPendingUserInput;
  cwd: string | undefined;
  /** Names the thread. */
  children: ReactNode;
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
  const disabled = !canOperate || sending;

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
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        send();
      }}
    >
      {children}
      {questions.map((question) => (
        <Question
          key={question.id}
          question={question}
          draft={drafts[question.id]}
          disabled={disabled}
          cwd={cwd}
          threadRef={threadRef}
          onChange={(draft) => setDraft(question.id, draft)}
        />
      ))}
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {request.dismissible ? (
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => void settle(dismiss({ environmentId, input: { threadId, requestId } }))}
          >
            Dismiss
          </Button>
        ) : null}
        <Button type="submit" disabled={disabled || answers === null}>
          {sending ? "Sending…" : "Send answer"}
        </Button>
      </div>
    </form>
  );
}

function Question({
  question,
  draft,
  disabled,
  cwd,
  threadRef,
  onChange,
}: {
  question: ThreadUserInputQuestion;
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
      className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent has-disabled:cursor-not-allowed"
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
    <div className="flex flex-col gap-2">
      <div id={id} className="wrap-anywhere">
        <ChatMarkdown text={question.question} cwd={cwd} threadRef={threadRef} lineBreaks />
      </div>
      {rows.length === 0 ? null : (
        <div className="-mx-2">
          {question.multiSelect ? (
            <div role="group" aria-labelledby={id}>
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
              <div>{rows}</div>
            </RadioGroup>
          )}
        </div>
      )}
      {question.allowCustomAnswer === false ? null : (
        <Textarea
          aria-label={rows.length === 0 ? "Answer" : "Your own answer"}
          placeholder={rows.length === 0 ? "Write an answer" : "Or write your own answer"}
          rows={1}
          disabled={disabled}
          value={draft?.customAnswer ?? ""}
          onChange={(event) =>
            onChange(setPendingUserInputCustomAnswer(question, draft, event.target.value))
          }
        />
      )}
    </div>
  );
}
