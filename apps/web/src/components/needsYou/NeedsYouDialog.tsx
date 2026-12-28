/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  anchorInboxRow,
  canSettleFromInbox,
  inboxRows,
  inboxSections,
  type InboxSection,
  type InboxWorkItem,
  inboxModelName,
  inboxSettlementWarning,
  NO_OPEN_ROW,
} from "@t3tools/client-runtime/state/needs-you";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadTitleActions, threadTitleDeadline } from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  AppWindowIcon,
  ArrowLeftIcon,
  CircleCheckIcon,
  HistoryIcon,
  InboxIcon,
  Undo2Icon,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { isEditableFocused } from "~/lib/editableFocus";
import { observeResize } from "~/lib/observeResize";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { rightPanelHostRef } from "~/rightPanelStore";
import { useThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { useNowAfter } from "../../hooks/useDeadline";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import {
  readThreadShell,
  useProject,
  useQuietThreadShellSelector,
  useServerConfigEnvironmentIds,
  useServerConfigs,
} from "../../state/entities";
import { useEnvironmentScopeDenied } from "../../state/session";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import {
  finishedUnreadThreadsAtom,
  inboxWorkAtom,
  setNeedsYouOpen,
  threadsNeedingYouAtom,
} from "../../state/needsYou";
import { childThreadApprovalsAtom, environmentThreadDetails } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { revealThreadPopout } from "../../threadPopoutStore";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { SnoozeMenuButton } from "../sidebar/SidebarThreadRow";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { ConnectedThreadPane } from "../workflows/WorkflowThreadPane";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { InboxUpdates } from "./InboxUpdates";
import { FinishedThread, SECOND_CLICK_MS, useInboxFocus } from "./FinishedThread";
import { InboxReplySentContext } from "./inboxReply";
import { QuestionCard } from "./QuestionCard";

type OpenThread = (threadId: ThreadId, environmentId?: EnvironmentId) => void;

/**
 * Fork: every thread's open questions and approvals in one place, answered there, and below them
 * the threads that finished since the user last looked.
 */
export function NeedsYouDialog() {
  const size = useClientSettings((s) => s.needsYouSize);
  const [detail, setDetail] = useState<ScopedThreadRef | null>(null);
  const detailTitle = useQuietThreadShellSelector(detail, (thread) => thread?.title ?? "Thread");
  const { settleThread, snoozeThread } = useThreadActions();
  const notice = useThreadUndoNotice(({ notice }) =>
    notice?.action === "Snoozed" || notice?.action === "Settled" ? notice : null,
  );
  const [section, setSection] = useState<InboxSection>("Inbox");
  const [stored, setRow] = useState(NO_OPEN_ROW);
  const { row, waiting, finished, shortcuts, select, reveal } = inboxRows(
    stored,
    useAtomValue(threadsNeedingYouAtom),
    useAtomValue(finishedUnreadThreadsAtom),
    "desktop",
  );
  if (row !== stored) setRow(row);
  const focus = useInboxFocus(row);
  const crowded = shortcuts.length + (notice ? 1 : 0) > 2;
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links inside the embedded chat can navigate directly, bypassing openThread
  useEffect(() => {
    if (!detail) return;
    return router.subscribe("onBeforeLoad", ({ pathChanged }) => {
      if (pathChanged) setNeedsYouOpen(false);
    });
  }, [detail, router]);
  const openThread = (threadRef: ScopedThreadRef) => {
    setNeedsYouOpen(false);
    if (revealThreadPopout(threadRef)) return;
    void router.navigate({ to: "/$environmentId/$threadId", params: threadRef });
  };
  const actions = (thread: EnvironmentThreadShell) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    return (
      <ThreadControls
        thread={thread}
        onInspect={() => {
          // A late send must not close a newer popup, even for the same thread.
          if (!revealThreadPopout(ref)) setDetail({ ...ref });
        }}
        onMove={async (until) => {
          if (!until) {
            const warning = inboxSettlementWarning(thread);
            if (warning) {
              const confirmed = await requestConfirmDialog(`${warning.title}\n${warning.message}`, {
                variant: "destructive",
              });
              if (!confirmed) return;
            }
            if (!canSettleFromInbox(thread, readThreadShell(ref))) return;
          }
          const result = await (until ? snoozeThread(ref, until) : settleThread(ref));
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add({
              type: "error",
              title: until ? "Could not snooze thread" : "Could not settle thread",
              description: error instanceof Error ? error.message : String(error),
            });
          }
        }}
      />
    );
  };
  return (
    <Dialog open onOpenChange={setNeedsYouOpen}>
      <DialogPopup
        data-inbox-size={size}
        className="sm:max-w-4xl sm:data-[inbox-size=compact]:max-w-2xl sm:data-[inbox-size=large]:max-w-6xl sm:data-[inbox-size=max]:max-w-none"
      >
        <DialogHeader>
          <div className="flex min-h-8 items-center gap-2 pe-6 sm:min-h-7">
            <DialogTitle>
              <span className={crowded ? "max-[440px]:sr-only" : undefined}>Needs you</span>
            </DialogTitle>
            <div
              className="flex min-w-0 flex-1 items-center gap-1"
              aria-live="polite"
              aria-atomic="true"
            >
              {shortcuts.map((shortcut) => (
                <div
                  key={shortcut.kind}
                  className="grid min-w-0 grid-cols-1 motion-safe:transition-opacity motion-safe:duration-150 motion-safe:starting:opacity-0"
                >
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSection("Inbox");
                      setRow(shortcut.jump());
                    }}
                    aria-label={shortcut.label}
                  >
                    {shortcut.kind === "back" && <ArrowLeftIcon />}
                    {shortcut.kind === "restored" && <HistoryIcon />}
                    {shortcut.kind === "arrivals" && <InboxIcon className="max-sm:hidden" />}
                    <span
                      key={shortcut.label}
                      className="max-w-[29vw] truncate tabular-nums motion-safe:animate-step-in"
                    >
                      {shortcut.kind === "arrivals" || shortcuts.length === 1 ? (
                        <span className="text-xs sm:hidden">{shortcut.compact}</span>
                      ) : null}
                      <span className="max-sm:hidden">{shortcut.label}</span>
                    </span>
                  </Button>
                </div>
              ))}
            </div>
            {notice ? (
              <Button size="sm" variant="ghost" onClick={() => void notice.undo()}>
                <Undo2Icon />
                <span className="max-sm:sr-only">
                  Undo {notice.action === "Snoozed" ? "snooze" : "settle"}
                </span>
                <span className="tabular-nums">({notice.count})</span>
              </Button>
            ) : null}
          </div>
          <ToggleGroup
            aria-label="View"
            value={[section]}
            onValueChange={(values) => {
              const selected = inboxSections.find((entry) => entry.value === values[0]);
              if (selected) setSection(selected.value);
            }}
          >
            {inboxSections.map(({ value, label }) => (
              <Toggle key={value} value={value}>
                {label}
              </Toggle>
            ))}
          </ToggleGroup>
          <DialogDescription className="sr-only">
            Questions, approvals, work across projects and device updates.
          </DialogDescription>
        </DialogHeader>
        {section === "Updates" ? (
          <DialogPanel>
            <InboxUpdates />
          </DialogPanel>
        ) : section === "Work" ? (
          <InboxPanel>
            <InboxWork
              actions={actions}
              openThread={openThread}
              onDecision={(thread) => {
                setRow(reveal(thread));
                setSection("Inbox");
              }}
            />
          </InboxPanel>
        ) : (
          <InboxPanel>
            {waiting.length + finished.length === 0 ? (
              <div className="motion-safe:animate-step-in">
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
              </div>
            ) : null}
            <ThreadGroup title="Questions and approvals" count={waiting.length} waiting>
              {waiting.map(({ key, thread }) => (
                <div
                  key={key}
                  data-inbox-row={key}
                  className="flex flex-col gap-3 motion-safe:animate-step-in"
                  ref={key === row.jumpedTo ? showRow : undefined}
                  onFocus={(event) => {
                    // All questions are expanded. Hold arrivals for the one being edited.
                    if (
                      key !== row.open &&
                      isEditableFocused(event.target) &&
                      !finished.some((entry) => entry.key === row.open)
                    ) {
                      setRow(select(key, false));
                    }
                  }}
                >
                  <ThreadRequests
                    thread={thread}
                    actions={actions(thread)}
                    threadRef={scopeThreadRef(thread.environmentId, thread.id)}
                    onOpenThread={(threadId, environmentId) =>
                      openThread({ threadId, environmentId: environmentId ?? thread.environmentId })
                    }
                  />
                </div>
              ))}
            </ThreadGroup>
            <ThreadGroup title="Finished" count={finished.length}>
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {finished.map(({ key, thread }) => (
                  <div
                    key={key}
                    data-inbox-row={key}
                    ref={key === row.open ? showRow : undefined}
                    className="motion-safe:animate-step-in"
                  >
                    <FinishedRow
                      thread={thread}
                      focus={focus}
                      actions={actions(thread)}
                      open={key === row.open}
                      advancing={row.jumpedTo !== null}
                      onOpenChange={(open) => setRow(select(open ? key : null, false))}
                      onOpenThread={openThread}
                    />
                  </div>
                ))}
              </div>
            </ThreadGroup>
          </InboxPanel>
        )}
        {detail ? (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setDetail(null);
            }}
          >
            <DialogPopup className="h-[90dvh] sm:max-w-6xl overflow-hidden">
              <div className="flex items-center gap-3 border-b py-2 ps-3 pe-12">
                <Button variant="ghost" onClick={() => setDetail(null)}>
                  <ArrowLeftIcon /> Needs you
                </Button>
                <DialogTitle className="min-w-0">
                  <span className="block truncate text-base" dir={textDirection(detailTitle)}>
                    {detailTitle}
                  </span>
                </DialogTitle>
              </div>
              <InboxReplySentContext
                value={() => setDetail((current) => (current === detail ? null : current))}
              >
                <ConnectedThreadPane threadRef={detail} onOpenThread={openThread} />
              </InboxReplySentContext>
            </DialogPopup>
          </Dialog>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

// Measure the natural content, never the animated wrapper. A short dialog stays centered as
// rows leave, and an interrupted resize continues from the height already on screen.
function easeInboxHeight(list: HTMLDivElement | null) {
  const content = list?.parentElement;
  const frame = content?.parentElement;
  const view = content?.ownerDocument.defaultView;
  const viewport = frame?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  if (!list || !content || !frame || !view || !viewport) return;
  const reduced = view.matchMedia("(prefers-reduced-motion: reduce)");
  let height = content.offsetHeight;
  let animation: Animation | undefined;
  const cancel = () => animation?.cancel();
  let anchor: { field: Element; measure: ReturnType<typeof anchorInboxRow> } | undefined;
  const onFocus = () => {
    const field = list.ownerDocument.activeElement;
    const card = field?.closest("[data-inbox-row]");
    if (!field || !card || !isEditableFocused(field)) return;
    // Carry existing padding across fields, but never into a replacement for a removed card.
    const baseline = anchor?.field.isConnected ? content : list;
    anchor = { field, measure: anchorInboxRow(baseline, card) };
  };
  list.addEventListener("focusin", onFocus);
  const stop = observeResize(list, () => {
    // A question can shrink before its row disappears from the thread list.
    if (anchor) {
      if (anchor.field !== list.ownerDocument.activeElement) anchor = undefined;
      const spacing = anchor?.measure(list);
      content.style.paddingTop = spacing ? `${spacing.paddingTop}px` : "";
      content.style.paddingBottom = spacing ? `${spacing.paddingBottom}px` : "";
    }
    const next = content.offsetHeight;
    if (height === next) return;
    const from = animation?.playState === "running" ? frame.offsetHeight : height;
    height = next;
    cancel();
    // Let showRow scroll to the full extent immediately, including the dialog padding.
    if (
      reduced.matches ||
      Math.abs(next - from) < 2 ||
      viewport.scrollHeight > viewport.clientHeight
    )
      return;
    // A manual toggle already animates the panel height. Following every frame with
    // another transition makes the dialog lag behind the user's click.
    if (
      content
        .getAnimations({ subtree: true })
        .some((effect) => "transitionProperty" in effect && effect.transitionProperty === "height")
    )
      return;
    animation = frame.animate([{ height: `${from}px` }, { height: `${next}px` }], {
      duration: 200,
      easing: "cubic-bezier(0.2, 0, 0, 1)",
    });
  });
  reduced.addEventListener("change", cancel);
  return () => {
    stop();
    cancel();
    list.removeEventListener("focusin", onFocus);
    reduced.removeEventListener("change", cancel);
  };
}

function InboxPanel({ children }: { children: ReactNode }) {
  const lastClick = useRef<{ timeStamp: number; clientX: number; clientY: number } | null>(null);
  // A replacement button gets a fresh click count, even for the second half of a double click.
  const guardAction = (event: MouseEvent) => {
    const { target, detail, timeStamp, clientX, clientY } = event;
    if (detail === 0 || !isElementOfAnyWindow(target)) return;
    if (!target.closest('button, [role="menuitem"]') || target.closest("label")) return;
    const last = lastClick.current;
    lastClick.current = { timeStamp, clientX, clientY };
    if (
      last &&
      timeStamp - last.timeStamp < SECOND_CLICK_MS &&
      Math.hypot(clientX - last.clientX, clientY - last.clientY) < 8
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  return (
    <DialogPanel>
      <div className="overflow-clip">
        <div>
          <div ref={easeInboxHeight} className="space-y-4" onClickCapture={guardAction}>
            {children}
          </div>
        </div>
      </div>
    </DialogPanel>
  );
}

function InboxWork({
  actions,
  openThread,
  onDecision,
}: {
  actions: (thread: EnvironmentThreadShell) => ReactNode;
  openThread: (ref: ScopedThreadRef) => void;
  onDecision: (thread: EnvironmentThreadShell) => void;
}) {
  const groups = useAtomValue(inboxWorkAtom);
  const configs = useServerConfigs();
  const openPr = useOpenPrLink();
  if (!groups.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <InboxIcon />
          </EmptyMedia>
          <EmptyTitle>No active work</EmptyTitle>
          <EmptyDescription>
            Questions, failed runs, running agents and open pull requests appear here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return groups.map(({ title, items }) => (
    <ThreadGroup
      key={title}
      title={title}
      count={items.length}
      waiting={items.some((item) => item.inInbox)}
    >
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {items.map((item) => {
          const { thread } = item;
          const ref = scopeThreadRef(thread.environmentId, thread.id);
          const host =
            configs.size > 1 ? configs.get(thread.environmentId)?.environment.label : undefined;
          return (
            <div key={scopedThreadKey(ref)} className="space-y-1 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <WorkHeading
                  item={item}
                  host={host}
                  onOpen={() => (item.inInbox ? onDecision(thread) : openThread(ref))}
                />
                {actions(thread)}
              </div>
              {item.links.map((link) => (
                <div key={link.url} className="text-xs">
                  <InlineButton
                    onClick={(event) => {
                      if (openPr(event, link.url, ref)) openThread(rightPanelHostRef(ref));
                    }}
                  >
                    <span className="text-start whitespace-normal wrap-anywhere">{link.label}</span>
                  </InlineButton>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </ThreadGroup>
  ));
}

function WorkHeading({
  item: { thread, status, inInbox },
  host,
  onOpen,
}: {
  item: InboxWorkItem;
  host: string | undefined;
  onOpen: () => void;
}) {
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  return (
    <div className="flex min-w-0 flex-1 flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-3">
      <ThreadHeading
        thread={thread}
        project={[project?.title, host].filter(Boolean).join(" · ")}
        since={null}
        onOpen={onOpen}
      />
      <Badge
        variant={inInbox ? "warning" : thread.runtime?.status === "failed" ? "error" : "secondary"}
      >
        {status}
      </Badge>
    </div>
  );
}

function ThreadControls({
  thread,
  onInspect,
  onMove,
}: {
  thread: EnvironmentThreadShell;
  onInspect: () => void;
  onMove: (until?: string) => Promise<void>;
}) {
  const { environmentId } = thread;
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const configLoaded = useServerConfigEnvironmentIds().has(environmentId);
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const now = useNowAfter(threadTitleDeadline(thread));
  const menu =
    configLoaded && !denied ? threadTitleActions(thread, new Date(now).toISOString()) : null;
  const move = async (until?: string) => {
    if (busy) return;
    setBusy(true);
    await onMove(until);
    setBusy(false);
  };
  return (
    <div
      role="group"
      aria-label={`Actions for ${thread.title}`}
      className="flex items-center gap-0.5"
    >
      <SharedTooltipTrigger
        label="Open in popup"
        render={
          <Button
            type="button"
            aria-label="Open in popup"
            variant="ghost-muted"
            size="icon-sm"
            onClick={onInspect}
          />
        }
      >
        <AppWindowIcon />
      </SharedTooltipTrigger>
      {menu?.snooze ? (
        <div className="flex h-7" inert={busy}>
          <SnoozeMenuButton
            open={snoozeOpen}
            onOpenChange={setSnoozeOpen}
            onSnooze={({ snoozedUntil }) => void move(snoozedUntil)}
            timestampFormat={timestampFormat}
            environmentId={environmentId}
            onDismissWoke={null}
          />
        </div>
      ) : null}
      {menu?.primary === "settleThread" && canSettleFromInbox(thread) ? (
        <SharedTooltipTrigger
          label="Settle thread"
          render={
            <Button
              type="button"
              aria-label="Settle thread"
              variant="ghost-muted"
              size="icon-sm"
              disabled={busy}
              onClick={() => void move()}
            />
          }
        >
          <CircleCheckIcon />
        </SharedTooltipTrigger>
      ) : null}
    </div>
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
  focus,
  actions,
  open,
  advancing,
  onOpenChange,
  onOpenThread,
}: {
  thread: EnvironmentThreadShell;
  focus: ReturnType<typeof useInboxFocus>;
  actions: ReactNode;
  open: boolean;
  advancing: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  return (
    <FinishedThread
      thread={thread}
      focus={focus}
      actions={actions}
      threadRef={threadRef}
      cwd={thread.worktreePath ?? project?.workspaceRoot}
      heading={
        <ThreadHeading
          thread={thread}
          project={project?.title}
          since={thread.latestRun?.completedAt ?? null}
        />
      }
      open={open}
      advancing={advancing}
      onOpenChange={onOpenChange}
      onOpenThread={() => onOpenThread(threadRef)}
    />
  );
}

function ThreadRequests({
  thread,
  actions,
  threadRef,
  onOpenThread,
}: {
  thread: EnvironmentThreadShell;
  actions: ReactNode;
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
    <div className="flex items-center gap-2">
      <h4 className="min-w-0 flex-1">
        <ThreadHeading
          thread={thread}
          project={project?.title}
          since={since}
          onOpen={() => onOpenThread(thread.id)}
        />
      </h4>
      {actions}
    </div>
  );

  return (
    <>
      {approvals.length > 0 && questions.length === 0 ? heading(null) : null}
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
  thread,
  project,
  since,
  onOpen,
}: {
  thread: EnvironmentThreadShell;
  project: string | undefined;
  since: string | null;
  onOpen?: () => void;
}) {
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}Z`);
  const { title } = thread;
  const model = useAtomValue(providersIgnoringCheckedAtAtom(thread.environmentId), (providers) =>
    inboxModelName(thread, providers),
  );
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs text-muted-foreground sm:flex-row sm:items-center sm:gap-3">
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
        <span className="flex min-w-0 items-center gap-1.5">
          {project ? <bdi className="truncate">{project}</bdi> : null}
          {project && model ? <span aria-hidden>·</span> : null}
          <bdi className="truncate">{model}</bdi>
        </span>
      </span>
      {since === null ? null : (
        <span className="shrink-0 tabular-nums">{formatRelativeTimeLabel(since, m, now)}</span>
      )}
    </span>
  );
}
