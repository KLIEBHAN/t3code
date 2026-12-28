/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { advanceInboxOpenRow, NO_OPEN_ROW } from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { InboxIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { isEditableFocused } from "~/lib/editableFocus";
import { observeResize } from "~/lib/observeResize";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useProject } from "../../state/entities";
import {
  finishedUnreadThreadsAtom,
  setNeedsYouOpen,
  threadsNeedingYouAtom,
} from "../../state/needsYou";
import { childThreadApprovalsAtom, environmentThreadDetails } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { revealThreadPopout } from "../../threadPopoutStore";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { Badge } from "../ui/badge";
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
import { FinishedThread } from "./FinishedThread";
import { QuestionCard } from "./QuestionCard";

type OpenThread = (threadId: ThreadId, environmentId?: EnvironmentId) => void;

/**
 * Fork: every thread's open questions and approvals in one place, answered there, and below them
 * the threads that finished since the user last looked.
 */
export function NeedsYouDialog() {
  const waiting = useAtomValue(threadsNeedingYouAtom);
  const finished = useAtomValue(finishedUnreadThreadsAtom);
  const finishedKeys = finished.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  const [stored, setRow] = useState(NO_OPEN_ROW);
  const row = advanceInboxOpenRow(stored, finishedKeys);
  if (row !== stored) setRow(row);
  const navigate = useNavigate();
  const openThread = (threadRef: ScopedThreadRef) => {
    setNeedsYouOpen(false);
    if (revealThreadPopout(threadRef)) return;
    void navigate({ to: "/$environmentId/$threadId", params: threadRef });
  };
  return (
    <Dialog open onOpenChange={setNeedsYouOpen}>
      <DialogPopup className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Needs you</DialogTitle>
          <DialogDescription className="sr-only">
            Questions, approvals and finished work from all your threads.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {waiting.length + finished.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <InboxIcon />
                </EmptyMedia>
                <EmptyTitle>Nothing needs you</EmptyTitle>
                <EmptyDescription>
                  When a thread asks a question, needs an approval or finishes, it shows here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}
          <ThreadGroup title="Questions and approvals" count={waiting.length} waiting>
            {waiting.map((thread) => {
              const threadRef = scopeThreadRef(thread.environmentId, thread.id);
              return (
                <ThreadRequests
                  key={scopedThreadKey(threadRef)}
                  thread={thread}
                  threadRef={threadRef}
                  onOpenThread={(threadId, environmentId) =>
                    openThread({ threadId, environmentId: environmentId ?? thread.environmentId })
                  }
                />
              );
            })}
          </ThreadGroup>
          <ThreadGroup title="Finished" count={finished.length}>
            <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
              {finished.map((thread, index) => {
                const key = finishedKeys[index]!;
                return (
                  <div key={key} ref={key === row.open ? showRow : undefined}>
                    <FinishedRow
                      thread={thread}
                      open={key === row.open}
                      onOpenChange={(open) =>
                        setRow({ ...row, open: open ? key : null, jumpedTo: null })
                      }
                      onOpenThread={openThread}
                    />
                  </div>
                );
              })}
            </div>
          </ThreadGroup>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function ThreadGroup({
  title,
  count,
  waiting,
  children,
}: {
  title: string;
  count: number;
  waiting?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  if (count === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
        <Badge variant={waiting ? "warning" : "secondary"}>
          {count === 1 ? "1 thread" : `${count} threads`}
        </Badge>
      </div>
      {children}
    </section>
  );
}

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Keeps the row in view while its answer expands and loads, until the user scrolls or clicks. */
const showRow = (row: HTMLElement | null) => {
  if (row === null) return;
  const doc = row.ownerDocument;
  const unobserve = observeResize(row, () => row.scrollIntoView({ block: "nearest" }));
  const onKeyDown = (event: KeyboardEvent) => {
    if (SCROLL_KEYS.has(event.key) && !isEditableFocused(event.target)) stop();
  };
  const stop = () => {
    unobserve();
    doc.removeEventListener("wheel", stop);
    doc.removeEventListener("pointerdown", stop);
    doc.removeEventListener("keydown", onKeyDown, true);
  };
  doc.addEventListener("wheel", stop, { passive: true });
  doc.addEventListener("pointerdown", stop);
  // Home and End can scroll the dialog even when the focused control stops propagation.
  doc.addEventListener("keydown", onKeyDown, true);
  return stop;
};

function FinishedRow({
  thread,
  open,
  onOpenChange,
  onOpenThread,
}: {
  thread: EnvironmentThreadShell;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  return (
    <FinishedThread
      thread={thread}
      threadRef={threadRef}
      cwd={thread.worktreePath ?? project?.workspaceRoot}
      heading={
        <ThreadHeading
          title={thread.title}
          project={project?.title}
          since={thread.latestRun?.completedAt ?? null}
        />
      }
      open={open}
      onOpenChange={onOpenChange}
      onOpenThread={() => onOpenThread(threadRef)}
    />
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
    <h4>
      <ThreadHeading
        title={thread.title}
        project={project?.title}
        since={since}
        onOpen={() => onOpenThread(thread.id)}
      />
    </h4>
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
  onOpen?: () => void;
}) {
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}Z`);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3 text-xs text-muted-foreground">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className="text-sm font-medium wrap-anywhere text-foreground"
          dir={textDirection(title)}
        >
          {onOpen ? (
            <InlineButton onClick={onOpen}>
              <span className="text-start whitespace-normal">{title}</span>
            </InlineButton>
          ) : (
            title
          )}
        </span>
        {project === undefined ? null : <bdi className="truncate">{project}</bdi>}
      </span>
      {since === null ? null : (
        <span className="shrink-0 tabular-nums">{formatRelativeTimeLabel(since, m, now)}</span>
      )}
    </span>
  );
}
