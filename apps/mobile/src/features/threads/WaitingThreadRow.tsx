/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { waitingSince } from "@t3tools/client-runtime/state/needs-you";
import {
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  ThreadPendingUserInput,
  ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ReactNode, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { useEnvironmentScope } from "../../state/session";
import { childThreadApprovalsAtom, environmentThreadDetails } from "../../state/threads";
import { useThreadRequests } from "../../state/use-selected-thread-requests";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ChildApproval } from "./ChildThreadApprovals";
import {
  type InboxActions,
  NeedsYouRowHeader,
  SecondTapGuard,
  ThreadMarkdown,
} from "./NeedsYouRow";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { type FocusedAnswer, QuestionAnswerSuggestions } from "./QuestionAnswerSuggestions";
import { QuestionAttachments } from "./QuestionAttachments";
import { useQuestionOptionPress } from "./useQuestionOptionPress";

type ThreadRequests = ReturnType<typeof useThreadRequests>;
type Submit = (command: Promise<unknown>) => Promise<void>;

/** Fork: a thread that waits on the user. Only the open one loads its requests. */
export function WaitingThreadRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly actions: InboxActions;
  readonly open: boolean;
  readonly onToggle: () => void;
  /** Suggestions appeared under the focused field and pushed the rest down by this much. */
  readonly onGrow: (height: number) => void;
}) {
  const { thread, open } = props;
  const approval = resolveThreadRequest(thread) === "approval";
  return (
    <View>
      <NeedsYouRowHeader
        thread={thread}
        actions={props.actions}
        since={new Date(waitingSince(thread)).toISOString()}
        status={
          <Text
            textRole="footnote"
            className={
              approval
                ? "font-t3-medium text-warning-foreground"
                : "font-t3-medium text-adaptive-indigo-600-300"
            }
          >
            {approval ? "Approval · " : "Question · "}
          </Text>
        }
        open={open}
        onToggle={props.onToggle}
      />
      {open ? (
        <View className="gap-3 px-4 pt-1 pb-4">
          <NextRequest thread={thread} onGrow={props.onGrow} />
        </View>
      ) : null}
    </View>
  );
}

/** The thread's requests one at a time: the next takes the place of the one just answered. */
function NextRequest({
  thread,
  onGrow,
}: {
  thread: EnvironmentThreadShell;
  onGrow: (height: number) => void;
}) {
  const { environmentId, id: threadId } = thread;
  const threadRef = { environmentId, threadId };
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const childApprovals = useAtomValue(childThreadApprovalsAtom(threadRef));
  const approvals = pending?.approvals ?? [];
  const userInputs = (pending?.userInputs ?? []).filter(
    ({ responseCapability }) => responseCapability !== "not_resumable",
  );
  const requests = useThreadRequests(thread, { approvals, userInputs });
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const selectDetail = useSelectWorkspaceDetail();
  // The margins line the text buttons up with the content.
  const openThread = (
    <View className="-ml-4 self-start">
      <Button
        tone="text"
        label="Open thread"
        onPress={() => selectDetail({ name: "Thread", params: { environmentId, threadId } })}
      />
    </View>
  );

  // One whose provider is gone cannot be answered, so it must not hide one that can.
  const approval = approvals.find(({ responseCapability }) => responseCapability === "live");
  const childApproval = childApprovals.find(
    (entry) => entry.approval.responseCapability === "live",
  );
  const question = userInputs[0];
  const total = approvals.length + childApprovals.length + userInputs.length;
  const more =
    total > 1 ? (
      <Text textRole="footnote" className="text-foreground-muted">
        {total === 2
          ? "1 more request after this one"
          : `${total - 1} more requests after this one`}
      </Text>
    ) : null;

  if (approval !== undefined) {
    return (
      <Request key={approval.requestId}>
        {(submit, busy) => (
          <>
            <PendingApprovalCard
              environmentId={environmentId}
              canOperateThread={canOperate}
              approval={approval}
              respondingApprovalId={busy ? approval.requestId : null}
              onRespond={(requestId, decision) =>
                submit(requests.onRespondToApproval(requestId, decision))
              }
            />
            {more}
            {openThread}
          </>
        )}
      </Request>
    );
  }
  if (childApproval !== undefined) {
    return (
      <Request key={childApproval.approval.requestId}>
        {() => (
          <>
            <ChildApproval entry={childApproval} />
            {more}
            {openThread}
          </>
        )}
      </Request>
    );
  }
  if (question !== undefined) {
    return (
      <Request key={question.requestId}>
        {(submit, busy) => {
          const disabled = busy || !canOperate;
          const send = () => void submit(requests.onSubmitUserInput());
          const submitDisabled = disabled || requests.activePendingUserInputAnswers === null;
          return (
            <>
              <Questions
                thread={thread}
                request={question}
                requests={requests}
                disabled={disabled}
                onSubmit={submitDisabled ? null : send}
                onGrow={onGrow}
              />
              <Button
                label={busy ? "Sending…" : "Send answer"}
                fullWidth
                tone={requests.activePendingUserInputAnswers ? "primary" : "secondary"}
                disabled={submitDisabled}
                onPress={send}
              />
              {more}
              <View className="-mr-4 flex-row justify-between">
                {openThread}
                {question.dismissible ? (
                  <Button
                    tone="text"
                    label="Dismiss"
                    disabled={disabled}
                    onPress={() => void submit(requests.onDismissUserInput())}
                  />
                ) : null}
              </View>
            </>
          );
        }}
      </Request>
    );
  }
  return (
    <>
      <Text textRole="footnote" className="text-foreground-muted">
        {pending === null ? "Loading…" : "Open the thread to answer this one."}
      </Text>
      {openThread}
    </>
  );
}

/** Runs one request's answer. Once sent it stays busy: the server takes it off the list. */
function Request({ children }: { children: (submit: Submit, busy: boolean) => ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit: Submit = async (command) => {
    setBusy(true);
    setError(null);
    const result = (await command) as AtomCommandResult<unknown, unknown> | undefined;
    if (result?._tag === "Success") return;
    setBusy(false);
    if (result === undefined || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : "Could not send your answer.");
  };
  return (
    <SecondTapGuard>
      {children(submit, busy)}
      {error === null ? null : (
        <Text
          textRole="footnote"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="text-danger-foreground"
        >
          {error}
        </Text>
      )}
    </SecondTapGuard>
  );
}

function Questions(props: {
  readonly thread: EnvironmentThreadShell;
  readonly request: ThreadPendingUserInput;
  readonly requests: ThreadRequests;
  readonly disabled: boolean;
  readonly onSubmit: (() => void) | null;
  readonly onGrow: (height: number) => void;
}) {
  const { thread, request, requests, disabled } = props;
  const pressOption = useQuestionOptionPress(
    request.requestId,
    requests.onSelectUserInputOption,
    props.onSubmit,
  );
  const [answering, setAnswering] = useState<FocusedAnswer | null>(null);
  return request.questions.map((question: ThreadUserInputQuestion) => {
    const draft: PendingUserInputDraftAnswer | undefined =
      requests.activePendingUserInputDrafts[question.id];
    return (
      <View key={question.id} className="gap-3">
        <ThreadMarkdown thread={thread} markdown={question.question} />
        {question.multiSelect ? (
          <Text textRole="footnote" className="text-foreground-muted">
            Select all that apply
          </Text>
        ) : null}
        {question.options.length === 0 ? null : (
          <View className="overflow-hidden rounded-2xl border border-foreground/15">
            {question.options.map((option, index) => {
              const value = option.value ?? option.label.trim();
              const selected = isPendingUserInputOptionSelected(question, draft, value);
              return (
                <View
                  key={value}
                  className={index > 0 ? "border-t border-foreground/15" : undefined}
                >
                  <ListChoiceRow
                    label={option.label}
                    {...(option.description && option.description !== option.label
                      ? { description: option.description }
                      : null)}
                    multiple={question.multiSelect === true}
                    selected={selected}
                    disabled={disabled}
                    onPress={({ nativeEvent }) =>
                      pressOption(question, value, selected, nativeEvent.timestamp)
                    }
                  />
                  {option.preview ? (
                    <View className="px-4 pb-3">
                      <ThreadMarkdown thread={thread} markdown={option.preview} />
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
        <QuestionAttachments
          thread={thread}
          requestId={request.requestId}
          question={question}
          questions={request.questions}
          disabled={disabled}
          value={draft?.customAnswer ?? ""}
          onChangeText={(value) =>
            requests.onChangeUserInputCustomAnswer(request.requestId, question.id, value)
          }
          onAnswering={question.initialAnswer === undefined ? setAnswering : undefined}
        />
        {answering?.question.id === question.id && !disabled ? (
          <AnswerSuggestions
            focused={answering}
            answer={draft?.customAnswer ?? ""}
            onGrow={props.onGrow}
          />
        ) : null}
      </View>
    );
  });
}

function AnswerSuggestions(props: {
  readonly focused: FocusedAnswer;
  readonly answer: string;
  readonly onGrow: (height: number) => void;
}) {
  const height = useRef(0);
  return (
    <View
      onLayout={({ nativeEvent }) => {
        const grown = nativeEvent.layout.height - height.current;
        height.current = nativeEvent.layout.height;
        if (grown > 0) props.onGrow(grown);
      }}
    >
      <QuestionAnswerSuggestions focused={props.focused} answer={props.answer} />
    </View>
  );
}
