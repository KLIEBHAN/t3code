import type { EnvironmentId, ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ForkDeviceUpdates, ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
  monitorHoldsWakeCompletion,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import { deadlineStore } from "../clock.ts";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "../environment/scoped.ts";

import { composerRunsDraftLocally } from "./composerDispatch.ts";
import { arrayElementsEqual } from "./entities.ts";
import { type EnvironmentThreadShell, threadRuntimeIsActive } from "./models.ts";
import { nextSnoozeWakeAfter } from "./threadListLayout.ts";
import { effectiveSnoozed, hasUnseenPermissionDenial } from "./threadSettled.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  resolveThreadRequest,
  type ThreadListStatus,
} from "./threadStatus.ts";

export function inboxModelName(
  { modelSelection: { instanceId, model } }: EnvironmentThreadShell,
  providers: ReadonlyArray<ServerProvider> | undefined,
) {
  const provider = providers?.find((entry) => entry.instanceId === instanceId);
  if (provider) {
    const slug = resolveSelectableModel(provider.driver, model, provider.models);
    const name = provider.models.find((entry) => entry.slug === slug)?.name;
    if (name) return name;
  }
  return formatModelSlugName(model);
}

/** When the thread began to wait on the user, in epoch milliseconds. */
export function waitingSince({
  source,
  pendingUserInputAt,
  updatedAt,
}: EnvironmentThreadShell): number {
  return source.pendingRuntimeRequest === null
    ? Date.parse(pendingUserInputAt ?? updatedAt)
    : DateTime.toEpochMillis(source.pendingRuntimeRequest.createdAt);
}

const needsYou = (thread: EnvironmentThreadShell) =>
  thread.hasPendingApprovals || thread.hasPendingUserInput || thread.pendingSubagentRequest != null;

const hiddenFromInbox = (thread: EnvironmentThreadShell, clock: { now: string }) =>
  thread.settledOverride === "settled" || effectiveSnoozed(thread, clock);

export function canSettleFromInbox(
  shown: EnvironmentThreadShell,
  thread: EnvironmentThreadShell | null = shown,
): boolean {
  return (
    thread !== null &&
    thread.source.pendingRuntimeRequest?.id === shown.source.pendingRuntimeRequest?.id &&
    !thread.hasPendingApprovals &&
    !thread.pendingSubagentRequest &&
    !threadRuntimeIsActive(thread.runtime) &&
    (!thread.hasPendingUserInput || thread.source.pendingRuntimeRequest?.blocking === false)
  );
}

/* oxlint-disable t3code/no-untranslated-copy -- Fork copy stays English outside upstream catalogs. */
export function inboxSettlementWarning(thread: EnvironmentThreadShell) {
  if (!thread.hasPendingUserInput) return null;
  return {
    title: `Settle “${thread.title}”?`,
    message:
      "This dismisses all open questions. Undo can reopen the thread, but cannot restore the questions.",
  };
}
/* oxlint-enable t3code/no-untranslated-copy */

const finishedAt = ({ latestRun }: EnvironmentThreadShell) =>
  Date.parse(latestRun?.completedAt ?? "");

/** A snooze can expire without a server event, even when the inbox is closed. */
export function makeNeedsYouAtoms(
  shells: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>,
  queuedKeys?: Atom.Atom<ReadonlySet<string>>,
) {
  const inbox = Atom.make((get) => {
    const threads = get(shells);
    const queued = queuedKeys && get(queuedKeys);
    let now = DateTime.nowUnsafe();
    for (;;) {
      const wake = nextSnoozeWakeAfter(threads, DateTime.toEpochMillis(now));
      if (wake === null) break;
      const deadline = deadlineStore(wake);
      const stop = deadline.subscribe(() => get.refreshSelf());
      if (!deadline.getSnapshot()) {
        get.addFinalizer(stop);
        break;
      }
      // A deadline passed during subscription won't notify us. Include it and arm the next one.
      stop();
      now = DateTime.max(DateTime.nowUnsafe(), DateTime.makeUnsafe(wake));
    }

    const clock = { now: DateTime.formatIso(now) };
    const waiting: EnvironmentThreadShell[] = [];
    const finished: EnvironmentThreadShell[] = [];
    const snoozed: EnvironmentThreadShell[] = [];
    for (const thread of threads) {
      if (thread.settledOverride === "settled") continue;
      if (effectiveSnoozed(thread, clock)) {
        snoozed.push(thread);
        continue;
      }
      if (needsYou(thread)) waiting.push(thread);
      else if (
        hasUnseenCompletion(thread) &&
        !monitorHoldsWakeCompletion(thread.source) &&
        resolveThreadListRowStatus(thread) === "ready" &&
        !queued?.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)))
      )
        finished.push(thread);
    }
    waiting.sort((left, right) => waitingSince(left) - waitingSince(right));
    finished.sort((left, right) => finishedAt(right) - finishedAt(left));
    snoozed.sort(
      (left, right) => Date.parse(left.snoozedUntil ?? "") - Date.parse(right.snoozedUntil ?? ""),
    );
    return { waiting, finished, snoozed, threads, clock };
  });
  const group = (name: "waiting" | "finished" | "snoozed") =>
    Atom.make((get) => get(inbox)[name]).pipe(
      Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
      Atom.withLabel(`needs-you-${name}`),
    );
  const inboxWorkAtom = Atom.make((get) => {
    const { threads, clock } = get(inbox);
    return workGroups(threads, clock);
  }).pipe(Atom.withLabel("needs-you-work"));
  return {
    threadsNeedingYouAtom: group("waiting"),
    finishedUnreadThreadsAtom: group("finished"),
    snoozedThreadsAtom: group("snoozed"),
    inboxWorkAtom,
  };
}

/** Whether a reply is a command that only the thread's composer runs, such as `/clear`. */
export const replyIsComposerCommand = (text: string): boolean =>
  composerRunsDraftLocally({
    text,
    holdsOnlyText: true,
    sideChat: true,
    usageLimits: true,
    codexFeedback: true,
    freshSession: true,
    fork: true,
  });

/** The active inbox row. `jumpedTo` asks the client to bring a newly active row into view. */
export interface InboxOpenRow {
  readonly keys: ReadonlyArray<string>;
  /** Notifications already shown during this visit, including ones an undo can bring back. */
  readonly seen: ReadonlyMap<string, string>;
  /** Undefined until a row opens, null once the user closed it. */
  readonly open: string | null | undefined;
  readonly jumpedTo: string | null;
  /** A jump from the header is temporary. A manual selection replaces it. */
  readonly resume: string | null;
  readonly restored: string | null;
}

export const NO_OPEN_ROW: InboxOpenRow = {
  keys: [],
  seen: new Map(),
  resume: null,
  restored: null,
  open: undefined,
  jumpedTo: null,
};

/**
 * Once the open row leaves the list, the one after it opens, or the first if it was the last.
 * `opensItself` is the row that opens while none has been open yet.
 */
function advanceInboxOpenRow(
  row: InboxOpenRow,
  keys: ReadonlyArray<string>,
  opensItself?: string,
): InboxOpenRow {
  if (arrayElementsEqual(row.keys, keys)) return row;
  const { open } = row;
  if (open === undefined) return { ...row, keys, open: opensItself, jumpedTo: null };
  if (open === null || keys.includes(open)) return { ...row, keys };
  const after = row.keys.slice(row.keys.indexOf(open) + 1);
  const next = after.find((key) => keys.includes(key)) ?? keys[0];
  return { ...row, keys, open: next, jumpedTo: next ?? null };
}

/** Keep the cards in place until the active thread leaves or the user asks to see new arrivals.
 * The contents and available actions always come from live threads. */
export function inboxRows(
  previous: InboxOpenRow,
  waiting: ReadonlyArray<EnvironmentThreadShell>,
  finished: ReadonlyArray<EnvironmentThreadShell>,
  surface: "desktop" | "mobile",
  composerErrors?: Readonly<Record<string, unknown>>,
) {
  const rows = new Map<
    string,
    { thread: EnvironmentThreadShell; waiting: boolean; stamp: string }
  >();
  // A thread finishing after a question is a new notification.
  const add = (thread: EnvironmentThreadShell, waiting: boolean) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    // Mobile presents one request at a time. A follow-up question needs its own tap guard.
    const request =
      waiting && surface === "mobile"
        ? `@${thread.source.pendingRuntimeRequest?.id ?? thread.pendingUserInputAt}`
        : "";
    const stamp = waiting
      ? (thread.source.pendingRuntimeRequest?.id ?? thread.pendingUserInputAt ?? thread.updatedAt)
      : (thread.latestRun?.completedAt ?? thread.updatedAt);
    rows.set(`${waiting ? "waiting" : "finished"}:${key}${request}`, { thread, waiting, stamp });
  };
  for (const thread of waiting) add(thread, true);
  for (const thread of finished) add(thread, false);

  const active = previous.open;
  const hold = active != null && rows.has(active);
  const keys = hold ? previous.keys.filter((key) => rows.has(key)) : [...rows.keys()];
  const unchanged = (key: string | null) =>
    key && rows.has(key) && previous.seen.get(key) === rows.get(key)?.stamp ? key : null;
  const resume = unchanged(previous.resume);
  let restored = unchanged(previous.restored);
  let approvals = 0;
  let questions = 0;
  let firstNew: string | undefined;
  if (hold && keys.length < rows.size) {
    const shown = new Set(keys);
    const returning: string[] = [];
    for (const [key, { thread, waiting }] of rows) {
      if (shown.has(key)) continue;
      // The outbox can restore a failed reply before its thread has changed.
      if (
        !waiting &&
        composerErrors?.[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))]
      ) {
        keys.push(key);
      } else if (unchanged(key)) {
        returning.push(key);
      } else {
        firstNew ??= key;
        if (waiting) {
          if (resolveThreadRequest(thread) === "approval") {
            if (approvals === 0) firstNew = key;
            approvals++;
          } else questions++;
        }
      }
    }
    if (returning.length) {
      keys.splice(keys.indexOf(active) + 1, 0, ...returning);
      restored = returning[0]!;
    }
  }
  // An interrupted draft comes first, then outstanding questions, then finished work.
  const next = resume ?? (waiting.length ? keys[0] : undefined);
  let row: InboxOpenRow =
    !hold && next && previous.open != null
      ? { ...previous, keys, open: next, jumpedTo: next }
      : advanceInboxOpenRow(
          previous,
          keys,
          surface === "desktop" || waiting.length > 0 ? keys[0] : undefined,
        );
  if (!hold && row.keys !== previous.keys) {
    const shown = new Set(previous.keys);
    restored =
      keys.find((key) => key !== row.open && !shown.has(key) && unchanged(key)) ?? restored;
  }
  if (restored === row.open) restored = null;
  const returnTo = hold ? resume : null;
  if (previous.resume !== returnTo || previous.restored !== restored) {
    row = { ...row, resume: returnTo, restored };
  }
  let seen: Map<string, string> | undefined;
  const visible = keys.map((key) => {
    const entry = rows.get(key)!;
    if (previous.seen.get(key) !== entry.stamp) {
      seen ??= new Map(previous.seen);
      seen.set(key, entry.stamp);
    }
    return { key, thread: entry.thread, waiting: entry.waiting };
  });
  if (seen) row = { ...row, seen };
  const select = (open: string | null, jump: boolean): InboxOpenRow => ({
    ...row,
    open,
    jumpedTo: jump ? open : null,
    resume: null,
    restored: null,
  });
  // Jumping to a restored card must leave unrelated arrivals behind their count.
  const shortcuts = [firstNew, row.restored, row.resume]
    .filter((key): key is string => key != null)
    .map((destination) => {
      const back = destination === row.resume;
      const reveal = destination === firstNew;
      const jump = (): InboxOpenRow => ({
        ...select(destination, true),
        keys: reveal ? [...rows.keys()] : keys,
        resume: back ? null : (row.resume ?? row.open ?? null),
        restored: destination === row.restored ? null : row.restored,
      });
      if (!reveal) {
        return {
          kind: back ? "back" : "restored",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- Fork copy stays English outside upstream catalogs.
          label: back ? `Back to ${rows.get(destination)!.thread.title}` : "Show restored",
          compact: back ? "Back" : "Restored",
          jump,
        };
      }
      const count = rows.size - keys.length;
      const done = count - approvals - questions;
      const types = [
        approvals && `${approvals} approval${approvals === 1 ? "" : "s"}`,
        questions && `${questions} question${questions === 1 ? "" : "s"}`,
        done && `${done} finished`,
      ].filter(Boolean);
      const extra = count - (approvals || questions || done);
      return {
        kind: "arrivals",
        label: types.join(" · "),
        compact: extra ? `${types[0]} +${extra}` : types.join(""),
        jump,
      };
    });
  return {
    row,
    waiting: visible.filter((entry) => entry.waiting),
    finished: visible.filter((entry) => !entry.waiting),
    shortcuts,
    select,
    reveal(thread: EnvironmentThreadShell) {
      for (const [key, entry] of rows) {
        if (
          entry.waiting &&
          entry.thread.id === thread.id &&
          entry.thread.environmentId === thread.environmentId
        ) {
          return {
            ...select(key, true),
            keys: keys.includes(key) ? keys : [key, ...keys],
            resume: key === row.open ? row.resume : (row.open ?? null),
          };
        }
      }
      return row;
    },
  };
}

export function resolveActiveInboxKey(
  keys: ReadonlyArray<string>,
  open: string | null | undefined,
): string | null {
  if (open != null && keys.includes(open)) return open;
  return keys[0] ?? null;
}

export function stepInboxRowKey(
  keys: ReadonlyArray<string>,
  current: string | null | undefined,
  delta: -1 | 1,
): string | null {
  if (keys.length === 0) return null;
  const index = current == null ? -1 : keys.indexOf(current);
  if (index === -1) return delta > 0 ? keys[0]! : keys[keys.length - 1]!;
  const next = Math.max(0, Math.min(keys.length - 1, index + delta));
  return keys[next] ?? null;
}

export function needsYouTabSummary(
  waitingCount: number,
  finishedCount: number,
  workGroups: ReadonlyArray<InboxWorkGroup>,
) {
  let workFailed = 0;
  let workTotal = 0;
  for (const group of workGroups) {
    workTotal += group.items.length;
    if (group.kind === "failed") workFailed += group.items.length;
  }
  return {
    inboxWaiting: waitingCount,
    inboxFinished: finishedCount,
    workFailed,
    workTotal,
  };
}

// Fork: both clients show the same short revision and only locally verified PR numbers.
const PROFILE_WARNING_MS = 36 * 3_600_000;
const PROFILE_WINDOW_MS = 7 * 86_400_000;

export function profileExpiryRemainingRatio(
  expiresAt: string | undefined,
  nowMs: number,
): number | null {
  if (!expiresAt) return null;
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return null;
  return Math.max(0, Math.min(1, (expiresMs - nowMs) / PROFILE_WINDOW_MS));
}

export interface ProfileExpiryPresentation {
  readonly label: string;
  readonly tone: "normal" | "warning" | "expired";
  readonly expiresAt: string;
}

/* oxlint-disable t3code/no-untranslated-copy -- Fork copy stays English outside upstream catalogs. */
function formatProfileExpiry(
  expiresAt: string | undefined,
  nowMs: number,
): ProfileExpiryPresentation | null {
  if (!expiresAt) return null;
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return null;
  const remaining = expiresMs - nowMs;
  if (remaining <= 0) {
    return { label: "Profile expired", tone: "expired", expiresAt };
  }
  if (remaining <= PROFILE_WARNING_MS) {
    const hours = Math.max(1, Math.ceil(remaining / 3_600_000));
    return {
      label: `Profile expires in ${hours}h`,
      tone: "warning",
      expiresAt,
    };
  }
  const days = Math.floor(remaining / 86_400_000);
  const hours = Math.floor((remaining % 86_400_000) / 3_600_000);
  return {
    label: hours > 0 ? `Profile valid ${days}d ${hours}h` : `Profile valid ${days}d`,
    tone: "normal",
    expiresAt,
  };
}

export function deviceUpdateRows(
  report: ForkDeviceUpdates,
  nowMs: number = DateTime.toEpochMillis(DateTime.nowUnsafe()),
) {
  type Build = NonNullable<ForkDeviceUpdates["mac"]["installed"]>;
  const name = (build: Build) =>
    [build.version, build.commit.slice(0, 10)].filter(Boolean).join(" · ");
  const prs = (build: Build, previous?: Build | null) =>
    build.pullRequests
      .filter((number) => !previous?.pullRequests.includes(number))
      .map((number) => `#${number}`)
      .join(" · ");
  const row = (device: "Mac" | "iPhone", { installed, staged }: ForkDeviceUpdates["mac"]) => {
    const installedExpiresMs = installed?.profileExpiresAt
      ? Date.parse(installed.profileExpiresAt)
      : Number.NaN;
    const stagedExpiresMs = staged?.profileExpiresAt
      ? Date.parse(staged.profileExpiresAt)
      : Number.NaN;
    const stagedRenewsProfile =
      Number.isFinite(stagedExpiresMs) &&
      (!Number.isFinite(installedExpiresMs) || stagedExpiresMs > installedExpiresMs);
    return {
      device,
      installed: installed ? name(installed) : "No installation reported",
      included: installed ? prs(installed) || "History unavailable" : "",
      profileExpiry: formatProfileExpiry(installed?.profileExpiresAt, nowMs),
      staged: staged ? name(staged) : null,
      available: staged ? prs(staged, installed) || null : null,
      stagedRenewsProfile,
      stagedProfileExpiry: formatProfileExpiry(staged?.profileExpiresAt, nowMs),
    };
  };
  return [row("Mac", report.mac), ...(report.iphone ? [row("iPhone", report.iphone)] : [])];
}

export type DeviceUpdateRow = ReturnType<typeof deviceUpdateRows>[number];

export interface DeviceUpdateStatusBadge {
  readonly label: string;
  readonly tone: "info" | "error" | "warning" | "success" | "neutral";
}

export function deviceUpdateStatusBadge(row: DeviceUpdateRow): DeviceUpdateStatusBadge {
  if (row.staged) return { label: "Update ready", tone: "info" };
  if (row.profileExpiry?.tone === "expired") {
    return { label: row.profileExpiry.label, tone: "error" };
  }
  if (row.profileExpiry?.tone === "warning") {
    return { label: row.profileExpiry.label, tone: "warning" };
  }
  if (row.installed === "No installation reported") {
    return { label: "Not reported", tone: "neutral" };
  }
  return { label: "Up to date", tone: "success" };
}

export function forkUpdateActionState(
  report: ForkDeviceUpdates | null,
  canMaintain: boolean,
  supportsControls = false,
) {
  const control = report?.control;
  const available = new Set(control?.availableActions ?? []);
  const busy = control?.activeAction != null;
  return {
    canCheck: canMaintain && !busy && (control ? available.has("check") : supportsControls),
    canInstallMac:
      canMaintain && !busy && available.has("install_mac") && report?.mac.staged != null,
    canInstallIphone: canMaintain && !busy && available.has("install_iphone"),
    activeAction: control?.activeAction ?? null,
    activeDetail: control?.activeDetail ?? null,
    lastResult: control?.lastResult ?? null,
  };
}

export function runningThreadsOnEnvironment(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentThreadShell["environmentId"],
): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.environmentId === environmentId && threadRuntimeIsActive(thread.runtime)) {
      count += 1;
    }
  }
  return count;
}
export const inboxSections = [
  { value: "Inbox", label: "Inbox" },
  { value: "Work", label: "Work" },
  { value: "Updates", label: "Updates" },
] as const;
export type InboxSection = (typeof inboxSections)[number]["value"];

function pullRequestStatus({ snapshot, watch }: EnvironmentThreadShell["pullRequests"][number]) {
  if (snapshot ? snapshot.state !== "open" : !watch) return null;
  if (snapshot?.mergeability === "conflicting" || watch?.conflicting) return "Conflicts";
  if (snapshot?.rebaseRequired || watch?.rebaseRequired) return "Rebase needed";
  if (snapshot?.reviewDecision === "changes-requested") return "Changes requested";
  if (snapshot?.checksState === "failing" || watch?.failedChecks.length) return "Checks failed";
  if (watch?.awaitingApproval?.length) return "Checks need approval";
  if (snapshot?.checksState === "pending" || watch?.checksPending) return "Checks pending";
  if (snapshot?.isDraft) return "Draft";
  if (snapshot?.reviewDecision === "review-required") return "Review required";
  if (snapshot?.checksState === "passing" || watch?.passed) return "Checks passed";
  return watch ? "Watching" : "Open";
}

const attentionLabels: Partial<Record<ThreadListStatus, string>> = {
  approval: "Approval",
  input: "Question",
  action: "Action needed",
  request: "Guest request",
  offline: "Offline",
  connecting: "Connecting",
  reconnecting: "Reconnecting",
};

export type InboxWorkGroupKind = "attention" | "failed" | "running" | "pull_request" | "snoozed";

export interface InboxWorkItem {
  thread: EnvironmentThreadShell;
  kind: InboxWorkGroupKind;
  status: string;
  inInbox: boolean;
  canStop: boolean;
  retryRunId: RunId | null;
  snoozedUntil: string | null;
  links: Array<{ url: string; label: string }>;
}

export interface InboxWorkGroup {
  kind: InboxWorkGroupKind;
  title: string;
  items: Array<InboxWorkItem>;
}

export interface InboxWorkFilter {
  readonly environmentId: EnvironmentId | null;
  readonly projectKey: string | null;
  readonly kind: InboxWorkGroupKind | "all";
}

export const EMPTY_WORK_FILTER: InboxWorkFilter = {
  environmentId: null,
  projectKey: null,
  kind: "all",
};

function workGroups(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  clock: { now: string },
): Array<InboxWorkGroup> {
  const decisions: InboxWorkItem[] = [];
  const failed: InboxWorkItem[] = [];
  const running: InboxWorkItem[] = [];
  const reviews: InboxWorkItem[] = [];
  for (const thread of threads) {
    if (hiddenFromInbox(thread, clock)) continue;
    const status = resolveThreadListStatus(thread);
    if (
      status === "ready" &&
      !thread.pullRequests.length &&
      !thread.runningSubagentCount &&
      !hasUnseenPermissionDenial(thread)
    )
      continue;
    const links = visibleThreadPullRequests(thread.pullRequests).flatMap((link) => {
      const state = pullRequestStatus(link);
      return state
        ? [{ url: link.url, label: `${link.repository}#${link.number} · ${state}` }]
        : [];
    });
    const canStop = threadRuntimeIsActive(thread.runtime);
    const retryRunId =
      status === "limited" &&
      thread.latestRun?.status === "failed" &&
      thread.runtime?.lastErrorClass === "usage_limit"
        ? thread.latestRun.runId
        : null;
    const item = {
      thread,
      links,
      inInbox: needsYou(thread),
      canStop,
      retryRunId,
      snoozedUntil: null,
    };
    const agents = thread.runningSubagentCount ?? 0;
    const attention = attentionLabels[status];
    if (attention) {
      decisions.push({ ...item, kind: "attention", status: attention });
    } else if (status === "failed" || status === "limited") {
      failed.push({
        ...item,
        kind: "failed",
        status: status === "limited" ? "Usage limit" : "Run failed",
      });
    } else if (status === "ready" && hasUnseenPermissionDenial(thread)) {
      decisions.push({ ...item, kind: "attention", status: "Permission denied" });
    } else if (agents) {
      running.push({
        ...item,
        kind: "running",
        status: `${agents} subagent${agents === 1 ? "" : "s"}`,
      });
    } else if (status === "working" || status === "preparing") {
      running.push({
        ...item,
        kind: "running",
        status: status === "preparing" ? "Preparing" : "Running",
      });
    } else if (thread.blockedOnThreadWait) {
      running.push({ ...item, kind: "running", status: "Waiting for thread" });
    } else if (
      backgroundWorkHoldsCompletion(
        thread.pendingBackgroundTasks.filter((task) => !isPullRequestWatchTask(task)),
      )
    ) {
      running.push({ ...item, kind: "running", status: "Background task" });
    } else if (links.length) {
      reviews.push({
        ...item,
        kind: "pull_request",
        status: links.length === 1 ? "Pull request" : `${links.length} pull requests`,
      });
    }
  }
  decisions.sort((a, b) => waitingSince(a.thread) - waitingSince(b.thread));
  return (
    [
      { kind: "attention", title: "Needs attention", items: decisions },
      { kind: "failed", title: "Failed", items: failed },
      { kind: "running", title: "Running", items: running },
      { kind: "pull_request", title: "Pull requests", items: reviews },
    ] satisfies Array<InboxWorkGroup>
  ).filter((group) => group.items.length > 0);
}

export function combineWorkGroups(
  activeGroups: ReadonlyArray<InboxWorkGroup>,
  snoozedThreads: ReadonlyArray<EnvironmentThreadShell>,
): Array<InboxWorkGroup> {
  if (snoozedThreads.length === 0) return [...activeGroups];
  const snoozedItems: InboxWorkItem[] = snoozedThreads.map((thread) => ({
    thread,
    kind: "snoozed",
    status: "Snoozed",
    inInbox: false,
    canStop: threadRuntimeIsActive(thread.runtime),
    retryRunId: null,
    snoozedUntil: thread.snoozedUntil ?? null,
    links: visibleThreadPullRequests(thread.pullRequests).flatMap((link) => {
      const state = pullRequestStatus(link);
      return state
        ? [{ url: link.url, label: `${link.repository}#${link.number} · ${state}` }]
        : [];
    }),
  }));
  return [...activeGroups, { kind: "snoozed", title: "Snoozed", items: snoozedItems }];
}

const WORK_KIND_SHORT_LABELS: Record<InboxWorkGroupKind, string> = {
  attention: "Attention",
  failed: "Failed",
  running: "Running",
  pull_request: "PRs",
  snoozed: "Snoozed",
};

export function workFilterOptions(
  groups: ReadonlyArray<InboxWorkGroup>,
  projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
    readonly title: string;
  }>,
  configs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "environment">>,
) {
  const projectTitleByKey = new Map<string, string>();
  for (const project of projects) {
    projectTitleByKey.set(
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    );
  }
  const hostCounts = new Map<EnvironmentId, number>();
  const projectCounts = new Map<string, { environmentId: EnvironmentId; count: number }>();
  const kinds: Array<{ kind: InboxWorkGroupKind; label: string; count: number }> = [];
  let totalCount = 0;

  for (const group of groups) {
    if (group.items.length === 0) continue;
    kinds.push({
      kind: group.kind,
      label: WORK_KIND_SHORT_LABELS[group.kind],
      count: group.items.length,
    });
    totalCount += group.items.length;
    for (const item of group.items) {
      const envId = item.thread.environmentId;
      hostCounts.set(envId, (hostCounts.get(envId) ?? 0) + 1);
      const key = scopedProjectKey(scopeProjectRef(envId, item.thread.projectId));
      const existing = projectCounts.get(key);
      projectCounts.set(key, {
        environmentId: envId,
        count: (existing?.count ?? 0) + 1,
      });
    }
  }

  const hosts = [...hostCounts.entries()]
    .map(([environmentId, count]) => ({
      environmentId,
      label: configs.get(environmentId)?.environment.label ?? String(environmentId),
      count,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const projectOptions = [...projectCounts.entries()]
    .map(([key, { environmentId, count }]) => {
      const hostLabel =
        hosts.length > 1 ? configs.get(environmentId)?.environment.label : undefined;
      const title = projectTitleByKey.get(key) ?? "Project";
      return {
        key,
        title,
        label: hostLabel ? `${title} · ${hostLabel}` : title,
        environmentId,
        count,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));

  return { totalCount, kinds, hosts, projects: projectOptions };
}

export function normalizeWorkFilter(
  filter: InboxWorkFilter,
  options: ReturnType<typeof workFilterOptions>,
): InboxWorkFilter {
  const kind =
    filter.kind !== "all" && !options.kinds.some((entry) => entry.kind === filter.kind)
      ? "all"
      : filter.kind;
  const environmentId =
    filter.environmentId !== null &&
    !options.hosts.some((entry) => entry.environmentId === filter.environmentId)
      ? null
      : filter.environmentId;
  const projectKey =
    filter.projectKey !== null &&
    !options.projects.some(
      (entry) =>
        entry.key === filter.projectKey &&
        (environmentId === null || entry.environmentId === environmentId),
    )
      ? null
      : filter.projectKey;
  return { kind, environmentId, projectKey };
}

export function isWorkFilterActive(filter: InboxWorkFilter): boolean {
  return filter.kind !== "all" || filter.environmentId !== null || filter.projectKey !== null;
}

export function workFiltersEqual(left: InboxWorkFilter, right: InboxWorkFilter): boolean {
  return (
    left.kind === right.kind &&
    left.environmentId === right.environmentId &&
    left.projectKey === right.projectKey
  );
}

export function visibleWorkProjects(
  options: ReturnType<typeof workFilterOptions>,
  filter: Pick<InboxWorkFilter, "environmentId">,
) {
  return options.projects.filter(
    (project) => filter.environmentId === null || project.environmentId === filter.environmentId,
  );
}

export function filterWorkGroups(
  groups: ReadonlyArray<InboxWorkGroup>,
  filter: InboxWorkFilter,
): Array<InboxWorkGroup> {
  const result: InboxWorkGroup[] = [];
  for (const group of groups) {
    if (filter.kind !== "all" && group.kind !== filter.kind) continue;
    const items = group.items.filter((item) => {
      if (filter.environmentId !== null && item.thread.environmentId !== filter.environmentId) {
        return false;
      }
      if (filter.projectKey !== null) {
        const key = scopedProjectKey(
          scopeProjectRef(item.thread.environmentId, item.thread.projectId),
        );
        if (key !== filter.projectKey) return false;
      }
      return true;
    });
    if (items.length > 0) {
      result.push({ ...group, items });
    }
  }
  return result;
}

export function updateReportUnavailable(
  connected: boolean,
  config: Pick<ServerConfig, "forkDeviceUpdates">,
  permitted: boolean,
) {
  if (!connected) return "Reconnect to see this environment’s update report.";
  if (!config.forkDeviceUpdates) return "This server doesn’t support update reports.";
  if (!permitted) return "You need diagnostics access to view this report.";
  return null;
}
/* oxlint-enable t3code/no-untranslated-copy */
