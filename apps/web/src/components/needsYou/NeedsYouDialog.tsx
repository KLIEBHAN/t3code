/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  canSettleFromInbox,
  combineWorkGroups,
  EMPTY_WORK_FILTER,
  filterWorkGroups,
  inboxModelName,
  inboxRows,
  inboxSections,
  inboxSettlementWarning,
  isWorkFilterActive,
  needsYouTabSummary,
  NO_OPEN_ROW,
  normalizeWorkFilter,
  resolveActiveInboxKey,
  stepInboxRowKey,
  visibleWorkProjects,
  waitingSince,
  workFilterOptions,
  workFiltersEqual,
  type InboxSection,
  type InboxWorkFilter,
  type InboxWorkGroupKind,
  type InboxWorkItem,
} from "@t3tools/client-runtime/state/needs-you";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadTitleActions, threadTitleDeadline } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  AppWindowIcon,
  ArrowLeftIcon,
  BellRingIcon,
  CircleCheckIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  FolderIcon,
  HistoryIcon,
  InboxIcon,
  MonitorIcon,
  RotateCwIcon,
  SquareIcon,
  Undo2Icon,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { isEditableFocused } from "~/lib/editableFocus";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { rightPanelHostRef } from "~/rightPanelStore";
import { useThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { useNowAfter } from "../../hooks/useDeadline";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import { cn, newMessageId } from "../../lib/utils";
import {
  readThreadShell,
  useProject,
  useProjects,
  useQuietThreadShellSelector,
  useServerConfigEnvironmentIds,
  useServerConfigs,
} from "../../state/entities";
import {
  finishedUnreadThreadsAtom,
  inboxWorkAtom,
  setNeedsYouOpen,
  snoozedThreadsAtom,
  threadsNeedingYouAtom,
} from "../../state/needsYou";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useEnvironmentScopeDenied } from "../../state/session";
import {
  childThreadApprovalsAtom,
  environmentThreadDetails,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { revealThreadPopout } from "../../threadPopoutStore";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { SnoozeMenuButton } from "../sidebar/SidebarThreadRow";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ConnectedThreadPane } from "../workflows/WorkflowThreadPane";
import { FinishedAnswer, SECOND_CLICK_MS, useInboxFocus } from "./FinishedThread";
import { InboxReplySentContext } from "./inboxReply";
import { InboxUpdates } from "./InboxUpdates";
import { QuestionCard } from "./QuestionCard";

type OpenThread = (threadId: ThreadId, environmentId?: EnvironmentId) => void;

const scrollSelectedRailItem = (element: HTMLButtonElement | null) => {
  element?.scrollIntoView({ block: "nearest" });
};

/**
 * Fork: two-column triage workspace for open questions, approvals, finished threads,
 * cross-project work, and fork device updates.
 */
export function NeedsYouDialog() {
  const size = useClientSettings((s) => s.needsYouSize);
  const [detail, setDetail] = useState<ScopedThreadRef | null>(null);
  const detailTitle = useQuietThreadShellSelector(detail, (thread) => thread?.title ?? "Thread");
  const { settleThread, snoozeThread, unsnoozeThread } = useThreadActions();
  const notice = useThreadUndoNotice(({ notice }) =>
    notice?.action === "Snoozed" || notice?.action === "Settled" ? notice : null,
  );
  const [section, setSection] = useState<InboxSection>("Inbox");
  const [stored, setRow] = useState(NO_OPEN_ROW);
  const waitingThreads = useAtomValue(threadsNeedingYouAtom);
  const finishedThreads = useAtomValue(finishedUnreadThreadsAtom);
  const activeWorkGroups = useAtomValue(inboxWorkAtom);
  const snoozedThreads = useAtomValue(snoozedThreadsAtom);
  const { row, waiting, finished, shortcuts, select, reveal } = inboxRows(
    stored,
    waitingThreads,
    finishedThreads,
    "desktop",
  );
  if (row !== stored) setRow(row);
  const focus = useInboxFocus(row);
  const allWorkGroups = combineWorkGroups(activeWorkGroups, snoozedThreads);
  const tabSummary = needsYouTabSummary(waiting.length, finished.length, allWorkGroups);
  const allInboxEntries = [...waiting, ...finished];
  const displayedInboxKeys = allInboxEntries.map((entry) => entry.key);
  const activeKey = resolveActiveInboxKey(displayedInboxKeys, row.open);
  const activeEntry =
    allInboxEntries.find((entry) => entry.key === activeKey) ?? allInboxEntries[0] ?? null;
  const crowded = shortcuts.length + (notice ? 1 : 0) > 2;
  const router = useRouter();
  const ownerWindow = useOwnerWindow();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links inside the embedded chat can navigate directly, bypassing openThread
  useEffect(() => {
    if (!detail) return;
    return router.subscribe("onBeforeLoad", ({ pathChanged }) => {
      if (pathChanged) setNeedsYouOpen(false);
    });
  }, [detail, router]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handle Inbox Up/Down queue navigation across the dialog's owner window
  useEffect(() => {
    if (section !== "Inbox" || detail !== null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (event.key !== "ArrowDown" && event.key !== "ArrowUp")
      ) {
        return;
      }
      if (isEditableFocused(event.target)) return;
      if (
        isElementOfAnyWindow(event.target) &&
        event.target.closest('[role="radiogroup"], [role="menu"], [role="listbox"], select')
      ) {
        return;
      }
      const next = stepInboxRowKey(
        displayedInboxKeys,
        activeKey,
        event.key === "ArrowDown" ? 1 : -1,
      );
      if (next !== null && next !== activeKey) {
        event.preventDefault();
        setRow(select(next, true));
      }
    };
    ownerWindow.addEventListener("keydown", onKeyDown);
    return () => ownerWindow.removeEventListener("keydown", onKeyDown);
  }, [activeKey, detail, displayedInboxKeys, ownerWindow, section, select]);

  const openThread = (threadRef: ScopedThreadRef) => {
    setNeedsYouOpen(false);
    if (revealThreadPopout(threadRef)) return;
    void router.navigate({ to: "/$environmentId/$threadId", params: threadRef });
  };

  const inspectThread = (thread: EnvironmentThreadShell) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    if (!revealThreadPopout(ref)) setDetail({ ...ref });
  };

  const moveThread = async (thread: EnvironmentThreadShell, until?: string) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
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
  };

  return (
    <Dialog open onOpenChange={setNeedsYouOpen}>
      <DialogPopup
        data-inbox-size={size}
        className="h-[88dvh] overflow-hidden sm:h-[min(82dvh,46rem)] sm:max-w-5xl sm:data-[inbox-size=compact]:h-[min(78dvh,40rem)] sm:data-[inbox-size=compact]:max-w-3xl sm:data-[inbox-size=large]:h-[min(88dvh,54rem)] sm:data-[inbox-size=large]:max-w-6xl sm:data-[inbox-size=max]:h-[92dvh] sm:data-[inbox-size=max]:max-w-none"
      >
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5 pe-12">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <DialogTitle>
              <span
                className={cn(
                  "inline-flex items-center gap-2 text-sm font-semibold",
                  crowded && "max-[440px]:sr-only",
                )}
              >
                <InboxIcon aria-hidden className="size-4 text-muted-foreground" />
                Needs you
              </span>
            </DialogTitle>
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
                  <span>{label}</span>
                  {value === "Inbox" && tabSummary.inboxWaiting + tabSummary.inboxFinished > 0 ? (
                    <Badge
                      size="sm"
                      variant={tabSummary.inboxWaiting > 0 ? "warning" : "secondary"}
                    >
                      <span className="tabular-nums">
                        {tabSummary.inboxWaiting > 0
                          ? tabSummary.inboxWaiting
                          : tabSummary.inboxFinished}
                      </span>
                    </Badge>
                  ) : null}
                  {value === "Work" && tabSummary.workTotal > 0 ? (
                    <Badge size="sm" variant={tabSummary.workFailed > 0 ? "error" : "secondary"}>
                      <span className="tabular-nums">
                        {tabSummary.workFailed > 0 ? tabSummary.workFailed : tabSummary.workTotal}
                      </span>
                    </Badge>
                  ) : null}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
          <div className="flex min-w-0 items-center gap-1.5" aria-live="polite" aria-atomic="true">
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
                    className="max-w-[26vw] truncate tabular-nums motion-safe:animate-step-in"
                  >
                    {shortcut.kind === "arrivals" || shortcuts.length === 1 ? (
                      <span className="text-xs sm:hidden">{shortcut.compact}</span>
                    ) : null}
                    <span className="max-sm:hidden">{shortcut.label}</span>
                  </span>
                </Button>
              </div>
            ))}
            {notice ? (
              <Button size="sm" variant="ghost" onClick={() => void notice.undo()}>
                <Undo2Icon />
                <span className="max-sm:sr-only">
                  Undo {notice.action === "Snoozed" ? "snooze" : "settle"}
                </span>
                <span className="tabular-nums">({notice.count})</span>
              </Button>
            ) : null}
            {section === "Inbox" && allInboxEntries.length > 1 && !crowded ? (
              <span className="hidden items-center gap-1 text-xs text-muted-foreground lg:inline-flex">
                <Kbd dir="ltr" variant="outline">
                  ↑↓
                </Kbd>
              </span>
            ) : null}
          </div>
          <DialogDescription className="sr-only">
            Questions, approvals, work across projects and device updates.
          </DialogDescription>
        </div>

        {section === "Updates" ? (
          <InboxUpdates />
        ) : section === "Work" ? (
          <InboxWork
            allGroups={allWorkGroups}
            onInspect={inspectThread}
            onMove={moveThread}
            openThread={openThread}
            onWake={async (ref) => {
              const result = await unsnoozeThread(ref);
              if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                const error = squashAtomCommandFailure(result);
                toastManager.add({
                  type: "error",
                  title: "Could not wake thread",
                  description: error instanceof Error ? error.message : String(error),
                });
              }
            }}
            onDecision={(thread) => {
              setRow(reveal(thread));
              setSection("Inbox");
            }}
          />
        ) : allInboxEntries.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6 motion-safe:animate-step-in">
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
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[264px_minmax(0,1fr)] lg:grid-cols-[292px_minmax(0,1fr)]">
            <aside
              aria-label="Inbox queue"
              className="flex min-h-0 flex-col border-b border-border bg-muted/25 md:border-e md:border-b-0 max-md:max-h-48"
            >
              <ScrollArea className="min-h-0 flex-1" scrollFade>
                <div className="flex flex-col gap-3 p-2.5">
                  {waiting.length > 0 ? (
                    <RailGroup title="Waiting for you" count={waiting.length}>
                      {waiting.map(({ key, thread }) => (
                        <InboxRailItem
                          key={key}
                          rowKey={key}
                          thread={thread}
                          waiting
                          selected={activeEntry?.key === key}
                          jumped={key === row.jumpedTo}
                          onSelect={() => setRow(select(key, false))}
                        />
                      ))}
                    </RailGroup>
                  ) : null}
                  {finished.length > 0 ? (
                    <RailGroup title="Finished" count={finished.length}>
                      {finished.map(({ key, thread }) => (
                        <InboxRailItem
                          key={key}
                          rowKey={key}
                          thread={thread}
                          waiting={false}
                          selected={activeEntry?.key === key}
                          jumped={key === row.jumpedTo}
                          onSelect={() => setRow(select(key, false))}
                        />
                      ))}
                    </RailGroup>
                  ) : null}
                </div>
              </ScrollArea>
            </aside>

            {activeEntry ? (
              <InboxDetailPane
                entry={activeEntry}
                focus={focus}
                onInspect={() => inspectThread(activeEntry.thread)}
                onMove={(until) => moveThread(activeEntry.thread, until)}
                onOpenThread={openThread}
                onFocusEditable={() => {
                  if (activeEntry.key !== row.open) setRow(select(activeEntry.key, false));
                }}
              />
            ) : null}
          </div>
        )}

        {detail ? (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setDetail(null);
            }}
          >
            <DialogPopup className="h-[90dvh] overflow-hidden sm:max-w-6xl">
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

function RailGroup({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <div className="flex items-center justify-between px-2 py-0.5 text-xs font-semibold text-muted-foreground">
        <h3 id={id}>{title}</h3>
        <span className="tabular-nums">{count}</span>
      </div>
      <div className="flex flex-col gap-0.5">{children}</div>
    </section>
  );
}

function InboxRailItem({
  rowKey,
  thread,
  waiting,
  selected,
  jumped,
  onSelect,
}: {
  rowKey: string;
  thread: EnvironmentThreadShell;
  waiting: boolean;
  selected: boolean;
  jumped: boolean;
  onSelect: () => void;
}) {
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}Z`);
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const requestKind = waiting ? resolveThreadRequest(thread) : null;
  const kindLabel = requestKind === "approval" ? "Approval" : waiting ? "Question" : null;
  const timestamp = waiting
    ? new Date(waitingSince(thread)).toISOString()
    : (thread.latestRun?.completedAt ?? null);
  return (
    <button
      type="button"
      data-inbox-row={rowKey}
      ref={jumped ? scrollSelectedRailItem : undefined}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected ? "bg-card shadow-xs ring-1 ring-inset ring-border" : "hover:bg-accent/60",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            waiting ? "bg-warning" : "bg-muted-foreground/45",
          )}
        />
        <span
          className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
          dir={textDirection(thread.title)}
        >
          {thread.title}
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 ps-3.5 text-xs text-muted-foreground">
        {kindLabel ? <span className="shrink-0">{kindLabel}</span> : null}
        {kindLabel && project?.title ? <span aria-hidden>·</span> : null}
        {project?.title ? <bdi className="min-w-0 truncate">{project.title}</bdi> : null}
        {timestamp ? (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0 tabular-nums">
              {formatRelativeTimeLabel(timestamp, m, now)}
            </span>
          </>
        ) : null}
      </span>
    </button>
  );
}

function InboxDetailPane({
  entry,
  focus,
  onInspect,
  onMove,
  onOpenThread,
  onFocusEditable,
}: {
  entry: { key: string; thread: EnvironmentThreadShell; waiting: boolean };
  focus: ReturnType<typeof useInboxFocus>;
  onInspect: () => void;
  onMove: (until?: string) => Promise<void>;
  onOpenThread: (threadRef: ScopedThreadRef) => void;
  onFocusEditable: () => void;
}) {
  const { thread, waiting } = entry;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const configs = useServerConfigs();
  const host = configs.size > 1 ? configs.get(thread.environmentId)?.environment.label : undefined;
  const model = useAtomValue(providersIgnoringCheckedAtAtom(thread.environmentId), (providers) =>
    inboxModelName(thread, providers),
  );
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}Z`);
  const requestKind = waiting ? resolveThreadRequest(thread) : null;
  const badgeLabel = requestKind === "approval" ? "Approval" : waiting ? "Question" : "Finished";
  const timestamp = waiting
    ? new Date(waitingSince(thread)).toISOString()
    : (thread.latestRun?.completedAt ?? null);
  const lastClick = useRef<{ timeStamp: number; clientX: number; clientY: number } | null>(null);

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
    <section
      aria-label={thread.title}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onClickCapture={guardAction}
      onFocus={(event) => {
        if (waiting && isEditableFocused(event.target)) onFocusEditable();
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3
            className="min-w-0 text-sm font-semibold wrap-anywhere text-foreground"
            dir={textDirection(thread.title)}
          >
            <InlineButton onClick={() => onOpenThread(threadRef)}>
              <span className="text-start whitespace-normal">{thread.title}</span>
            </InlineButton>
          </h3>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Badge variant={waiting ? "warning" : "secondary"}>{badgeLabel}</Badge>
            {project?.title ? <bdi className="truncate">{project.title}</bdi> : null}
            {project?.title && model ? <span aria-hidden>·</span> : null}
            {model ? <bdi className="truncate">{model}</bdi> : null}
            {host ? (
              <>
                <span aria-hidden>·</span>
                <bdi className="truncate">{host}</bdi>
              </>
            ) : null}
            {timestamp ? (
              <>
                <span aria-hidden>·</span>
                <span className="shrink-0 tabular-nums">
                  {formatRelativeTimeLabel(timestamp, m, now)}
                </span>
              </>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <ThreadControls thread={thread} onInspect={onInspect} onMove={onMove} />
          <Button size="sm" variant="outline" onClick={() => onOpenThread(threadRef)}>
            <ExternalLinkIcon />
            <span className="max-sm:sr-only">Thread</span>
          </Button>
        </div>
      </div>

      <ScrollArea key={entry.key} className="min-h-0 flex-1" scrollFade>
        <div className="flex flex-col gap-4 p-5">
          {waiting ? (
            <ThreadDetailRequests
              key={entry.key}
              thread={thread}
              threadRef={threadRef}
              cwd={thread.worktreePath ?? project?.workspaceRoot}
              onOpenThread={(threadId, environmentId) =>
                onOpenThread({ threadId, environmentId: environmentId ?? thread.environmentId })
              }
            />
          ) : (
            <FinishedAnswer
              key={entry.key}
              embedded
              thread={thread}
              focus={focus}
              threadRef={threadRef}
              cwd={thread.worktreePath ?? project?.workspaceRoot}
              onOpenThread={() => onOpenThread(threadRef)}
            />
          )}
        </div>
      </ScrollArea>
    </section>
  );
}

function ThreadDetailRequests({
  thread,
  threadRef,
  cwd,
  onOpenThread,
}: {
  thread: EnvironmentThreadShell;
  threadRef: ScopedThreadRef;
  cwd: string | undefined;
  onOpenThread: OpenThread;
}) {
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const childApprovals = useAtomValue(childThreadApprovalsAtom(threadRef));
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

  if (approvals.length + questions.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {requests === null ? "Loading…" : "Open the thread to answer this one."}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4 motion-safe:animate-step-in">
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
          embedded
          threadRef={threadRef}
          request={request}
          cwd={cwd}
        />
      ))}
    </div>
  );
}

function workKindDotClass(kind: InboxWorkGroupKind) {
  if (kind === "attention") return "bg-warning";
  if (kind === "failed") return "bg-destructive";
  if (kind === "running") return "bg-success";
  if (kind === "pull_request") return "bg-info";
  return "bg-muted-foreground/45";
}

function InboxWork({
  allGroups,
  onInspect,
  onMove,
  openThread,
  onWake,
  onDecision,
}: {
  allGroups: ReturnType<typeof combineWorkGroups>;
  onInspect: (thread: EnvironmentThreadShell) => void;
  onMove: (thread: EnvironmentThreadShell, until?: string) => Promise<void>;
  openThread: (ref: ScopedThreadRef) => void;
  onWake: (ref: ScopedThreadRef) => Promise<void>;
  onDecision: (thread: EnvironmentThreadShell) => void;
}) {
  const configs = useServerConfigs();
  const projects = useProjects();
  const openPr = useOpenPrLink();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const startTurn = useAtomCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const [filter, setFilter] = useState<InboxWorkFilter>(EMPTY_WORK_FILTER);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const options = workFilterOptions(allGroups, projects, configs);
  const effectiveFilter = normalizeWorkFilter(filter, options);
  if (!workFiltersEqual(filter, effectiveFilter)) {
    setFilter(effectiveFilter);
  }
  const filteredGroups = filterWorkGroups(allGroups, effectiveFilter);
  const hasFilter = isWorkFilterActive(effectiveFilter);
  const visibleProjects = visibleWorkProjects(options, effectiveFilter);

  if (!allGroups.length) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <InboxIcon />
            </EmptyMedia>
            <EmptyTitle>No active work</EmptyTitle>
            <EmptyDescription>
              Questions, failed runs, running agents, open pull requests and snoozed threads appear
              here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const runStop = async (item: InboxWorkItem) => {
    const ref = scopeThreadRef(item.thread.environmentId, item.thread.id);
    const key = `stop:${scopedThreadKey(ref)}`;
    if (busyKey !== null) return;
    setBusyKey(key);
    const result = await interruptTurn({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId },
    });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Could not stop agent",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const runRetry = async (item: InboxWorkItem) => {
    if (item.retryRunId === null) return;
    const ref = scopeThreadRef(item.thread.environmentId, item.thread.id);
    const key = `retry:${scopedThreadKey(ref)}`;
    if (busyKey !== null) return;
    setBusyKey(key);
    const result = await startTurn({
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        manualContinuationOfRunId: item.retryRunId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: "",
          attachments: [],
        },
        runtimeMode: item.thread.runtimeMode,
        interactionMode: item.thread.interactionMode,
        dispatchMode: "start",
      },
    });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Could not retry failed run",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const runWake = async (item: InboxWorkItem) => {
    const ref = scopeThreadRef(item.thread.environmentId, item.thread.id);
    const key = `wake:${scopedThreadKey(ref)}`;
    if (busyKey !== null) return;
    setBusyKey(key);
    await onWake(ref);
    setBusyKey(null);
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[224px_minmax(0,1fr)] lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside
        aria-label="Work filters"
        className="flex min-h-0 flex-col border-b border-border bg-muted/25 md:border-e md:border-b-0 max-md:max-h-48"
      >
        <ScrollArea className="min-h-0 flex-1" scrollFade>
          <div className="flex flex-col gap-3 p-2.5">
            <div className="flex flex-col gap-0.5">
              <div className="px-2 py-0.5 text-xs font-semibold text-muted-foreground">Status</div>
              <FacetRow
                selected={effectiveFilter.kind === "all"}
                dotClass="bg-muted-foreground/45"
                label="All work"
                count={options.totalCount}
                onClick={() => setFilter((current) => ({ ...current, kind: "all" }))}
              />
              {options.kinds.map((entry) => (
                <FacetRow
                  key={entry.kind}
                  selected={effectiveFilter.kind === entry.kind}
                  dotClass={workKindDotClass(entry.kind)}
                  label={entry.label}
                  count={entry.count}
                  onClick={() => setFilter((current) => ({ ...current, kind: entry.kind }))}
                />
              ))}
            </div>

            {options.hosts.length > 1 ? (
              <div className="flex flex-col gap-0.5 border-t border-border pt-2.5">
                <div className="px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                  Machines
                </div>
                <FacetRow
                  selected={effectiveFilter.environmentId === null}
                  icon={<MonitorIcon className="size-3.5 shrink-0 text-muted-foreground" />}
                  label="All machines"
                  count={options.totalCount}
                  onClick={() =>
                    setFilter((current) => ({ ...current, environmentId: null, projectKey: null }))
                  }
                />
                {options.hosts.map((host) => (
                  <FacetRow
                    key={host.environmentId}
                    selected={effectiveFilter.environmentId === host.environmentId}
                    icon={<MonitorIcon className="size-3.5 shrink-0 text-muted-foreground" />}
                    label={host.label}
                    count={host.count}
                    onClick={() =>
                      setFilter((current) => ({
                        ...current,
                        environmentId: host.environmentId,
                        projectKey: null,
                      }))
                    }
                  />
                ))}
              </div>
            ) : null}

            {visibleProjects.length > 1 ? (
              <div className="flex flex-col gap-0.5 border-t border-border pt-2.5">
                <div className="px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                  Projects
                </div>
                <FacetRow
                  selected={effectiveFilter.projectKey === null}
                  icon={<FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />}
                  label="All projects"
                  count={visibleProjects.reduce((sum, p) => sum + p.count, 0)}
                  onClick={() => setFilter((current) => ({ ...current, projectKey: null }))}
                />
                {visibleProjects.map((project) => (
                  <FacetRow
                    key={project.key}
                    selected={effectiveFilter.projectKey === project.key}
                    icon={<FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />}
                    label={effectiveFilter.environmentId === null ? project.label : project.title}
                    count={project.count}
                    onClick={() =>
                      setFilter((current) => ({ ...current, projectKey: project.key }))
                    }
                  />
                ))}
              </div>
            ) : null}

            {hasFilter ? (
              <div className="border-t border-border pt-2">
                <Button
                  size="sm"
                  variant="ghost"
                  className="w-full"
                  onClick={() => setFilter(EMPTY_WORK_FILTER)}
                >
                  Clear filters
                </Button>
              </div>
            ) : null}
          </div>
        </ScrollArea>
      </aside>

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="space-y-4 p-4 sm:p-5">
          {!filteredGroups.length ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No matching work</EmptyTitle>
                <EmptyDescription>
                  Try clearing the project, machine or status filter.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            filteredGroups.map(({ kind, title, items }) => (
              <section key={kind} className="space-y-2">
                <div className="flex items-center justify-between px-0.5 text-xs font-semibold text-muted-foreground">
                  <span className="inline-flex items-center gap-2">
                    <span
                      aria-hidden
                      className={cn("size-1.5 rounded-full", workKindDotClass(kind))}
                    />
                    {title}
                  </span>
                  <span className="tabular-nums">{items.length}</span>
                </div>
                <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                  {items.map((item) => {
                    const { thread } = item;
                    const ref = scopeThreadRef(thread.environmentId, thread.id);
                    const key = scopedThreadKey(ref);
                    const host =
                      configs.size > 1
                        ? configs.get(thread.environmentId)?.environment.label
                        : undefined;
                    return (
                      <WorkListRow
                        key={key}
                        item={item}
                        host={host}
                        busy={busyKey !== null}
                        onOpen={() => (item.inInbox ? onDecision(thread) : openThread(ref))}
                        onOpenThread={() => openThread(ref)}
                        onStop={() => void runStop(item)}
                        onRetry={() => void runRetry(item)}
                        onWake={() => void runWake(item)}
                        onInspect={() => onInspect(thread)}
                        onMove={(until) => onMove(thread, until)}
                        onOpenPr={(event, url) => {
                          if (openPr(event, url, ref)) openThread(rightPanelHostRef(ref));
                        }}
                      />
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function FacetRow({
  selected,
  dotClass,
  icon,
  label,
  count,
  onClick,
}: {
  selected: boolean;
  dotClass?: string;
  icon?: ReactNode;
  label: string;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected
          ? "bg-card font-medium text-foreground shadow-xs ring-1 ring-inset ring-border"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        {dotClass ? (
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
        ) : null}
        {icon}
        <span className="truncate" dir="auto">
          {label}
        </span>
      </span>
      <span className="shrink-0 tabular-nums text-muted-foreground">{count}</span>
    </button>
  );
}

function WorkListRow({
  item,
  host,
  busy,
  onOpen,
  onOpenThread,
  onStop,
  onRetry,
  onWake,
  onInspect,
  onMove,
  onOpenPr,
}: {
  item: InboxWorkItem;
  host: string | undefined;
  busy: boolean;
  onOpen: () => void;
  onOpenThread: () => void;
  onStop: () => void;
  onRetry: () => void;
  onWake: () => void;
  onInspect: () => void;
  onMove: (until?: string) => Promise<void>;
  onOpenPr: (event: MouseEvent<HTMLButtonElement>, url: string) => void;
}) {
  const { thread, status, inInbox, kind, snoozedUntil, links } = item;
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const model = useAtomValue(providersIgnoringCheckedAtAtom(thread.environmentId), (providers) =>
    inboxModelName(thread, providers),
  );
  const denied = useEnvironmentScopeDenied(thread.environmentId, AuthOrchestrationOperateScope);
  const badgeText =
    kind === "snoozed" && snoozedUntil
      ? `Until ${new Date(snoozedUntil).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}`
      : status;
  const accentClass =
    kind === "failed"
      ? "border-s-2 border-s-destructive"
      : kind === "attention"
        ? "border-s-2 border-s-warning"
        : undefined;

  return (
    <div className={cn("flex flex-col gap-1.5 px-3.5 py-2.5", accentClass)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div
            className="min-w-0 text-sm font-medium wrap-anywhere text-foreground"
            dir={textDirection(thread.title)}
          >
            <InlineButton onClick={onOpen}>
              <span className="text-start whitespace-normal">{thread.title}</span>
            </InlineButton>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {project?.title ? <bdi className="truncate">{project.title}</bdi> : null}
            {project?.title && host ? <span aria-hidden>·</span> : null}
            {host ? <bdi className="truncate">{host}</bdi> : null}
            {(project?.title || host) && model ? <span aria-hidden>·</span> : null}
            {model ? <bdi className="truncate">{model}</bdi> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge
            variant={
              inInbox
                ? "warning"
                : kind === "failed"
                  ? "error"
                  : kind === "pull_request"
                    ? "info"
                    : "secondary"
            }
          >
            {badgeText}
          </Badge>
          {!denied && inInbox ? (
            <Button size="sm" variant="secondary" onClick={onOpen}>
              Answer
            </Button>
          ) : null}
          {!denied && item.retryRunId !== null ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={onRetry}>
              <RotateCwIcon />
              Retry
            </Button>
          ) : null}
          {!denied && item.canStop ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={onStop}>
              <SquareIcon />
              Stop
            </Button>
          ) : null}
          {!denied && kind === "snoozed" ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={onWake}>
              <BellRingIcon />
              Wake
            </Button>
          ) : null}
          <WorkRowOverflowMenu
            thread={thread}
            onInspect={onInspect}
            onMove={onMove}
            onOpenThread={onOpenThread}
          />
        </div>
      </div>
      {links.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {links.map((link) => (
            <InlineButton key={link.url} onClick={(event) => onOpenPr(event, link.url)}>
              <span className="inline-flex items-center gap-1 text-start whitespace-normal wrap-anywhere">
                <PullRequestGlyph.pullRequest aria-hidden className="size-3 shrink-0" />
                {link.label}
              </span>
            </InlineButton>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function WorkRowOverflowMenu({
  thread,
  onInspect,
  onMove,
  onOpenThread,
}: {
  thread: EnvironmentThreadShell;
  onInspect: () => void;
  onMove: (until?: string) => Promise<void>;
  onOpenThread: () => void;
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
  const canSettle = menu?.primary === "settleThread" && canSettleFromInbox(thread);

  const move = async (until?: string) => {
    if (busy) return;
    setBusy(true);
    await onMove(until);
    setBusy(false);
  };

  return (
    <div className="flex items-center gap-0.5">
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
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              aria-label={`More actions for ${thread.title}`}
              variant="ghost-muted"
              size="icon-sm"
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={onInspect}>
            <AppWindowIcon />
            Open in popup
          </MenuItem>
          <MenuItem onClick={onOpenThread}>
            <ExternalLinkIcon />
            Open thread
          </MenuItem>
          {canSettle ? (
            <>
              <MenuSeparator />
              <MenuItem disabled={busy} onClick={() => void move()}>
                <CircleCheckIcon />
                Settle thread
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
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
