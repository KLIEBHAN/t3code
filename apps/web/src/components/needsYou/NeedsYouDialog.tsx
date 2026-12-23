/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { InboxIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useProject } from "../../state/entities";
import { setNeedsYouOpen, threadsNeedingYouAtom } from "../../state/needsYou";
import { childThreadApprovalsAtom, environmentThreadDetails } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { revealThreadPopout } from "../../threadPopoutStore";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { InlineButton } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { QuestionCard } from "./QuestionCard";

type OpenThread = (threadId: ThreadId, environmentId?: EnvironmentId) => void;

/** Fork: every thread's open questions and approvals in one place, answered there. */
export function NeedsYouDialog() {
  const threads = useAtomValue(threadsNeedingYouAtom);
  const navigate = useNavigate();
  return (
    <Dialog open onOpenChange={setNeedsYouOpen}>
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Needs you</DialogTitle>
          <DialogDescription>Questions and approvals from all your threads.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {threads.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <InboxIcon />
                </EmptyMedia>
                <EmptyTitle>Nothing needs you</EmptyTitle>
                <EmptyDescription>
                  When a thread asks a question or needs an approval, answer it here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            threads.map((thread) => {
              const threadRef = scopeThreadRef(thread.environmentId, thread.id);
              return (
                <ThreadRequests
                  key={scopedThreadKey(threadRef)}
                  thread={thread}
                  threadRef={threadRef}
                  onOpenThread={(threadId, childEnvironmentId) => {
                    const environmentId = childEnvironmentId ?? thread.environmentId;
                    setNeedsYouOpen(false);
                    if (revealThreadPopout({ environmentId, threadId })) return;
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: { environmentId, threadId },
                    });
                  }}
                />
              );
            })
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function ThreadRequests({
  thread,
  threadRef,
  onOpenThread,
}: {
  thread: EnvironmentThreadShell;
  threadRef: ScopedThreadRef;
  onOpenThread: OpenThread;
}) {
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const childApprovals = useAtomValue(childThreadApprovalsAtom(threadRef));
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const approvals = [
    ...(requests?.approvals ?? []).map((approval) => ({
      thread: threadRef,
      title: thread.title,
      approval,
    })),
    ...childApprovals,
  ];
  const questions = (requests?.userInputs ?? []).filter(
    (request) => request.responseCapability !== "not_resumable",
  );
  const heading = (since: string | null) => (
    <ThreadHeading
      title={thread.title}
      project={project?.title}
      since={since}
      onOpen={() => onOpenThread(thread.id)}
    />
  );

  return (
    <>
      {approvals.map((entry) => (
        <ChildApproval
          key={`${entry.thread.threadId}:${entry.approval.requestId}`}
          entry={entry}
          onOpenThread={onOpenThread}
        />
      ))}
      {questions.map((request) => (
        <QuestionCard
          key={request.requestId}
          threadRef={threadRef}
          request={request}
          cwd={thread.worktreePath ?? project?.workspaceRoot}
        >
          {heading(request.createdAt)}
        </QuestionCard>
      ))}
      {approvals.length + questions.length === 0 ? (
        <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4">
          {heading(null)}
          <p className="text-sm text-muted-foreground">
            {requests === null ? "Loading…" : "Open the thread to answer this one."}
          </p>
        </div>
      ) : null}
    </>
  );
}

function ThreadHeading({
  title,
  project,
  since,
  onOpen,
}: {
  title: string;
  project: string | undefined;
  since: string | null;
  onOpen: () => void;
}): ReactNode {
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}Z`);
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-sm">
      {/* The padding keeps the truncation from clipping the focus ring. */}
      <h3 className="-m-1 min-w-0 truncate p-1 font-medium" dir={textDirection(title)}>
        <InlineButton onClick={onOpen}>{title}</InlineButton>
      </h3>
      <span className="ml-auto flex min-w-0 shrink-0 gap-2 text-xs text-muted-foreground">
        {project === undefined ? null : <bdi className="max-w-40 truncate">{project}</bdi>}
        {since === null ? null : <span>{formatRelativeTimeLabel(since, m, now)}</span>}
      </span>
    </div>
  );
}
