import type { ServerProvider } from "@t3tools/contracts/server";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import { deadlineStore } from "../clock.ts";
import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";

import { composerRunsDraftLocally } from "./composerDispatch.ts";
import { arrayElementsEqual } from "./entities.ts";
import { type EnvironmentThreadShell, threadRuntimeIsActive } from "./models.ts";
import { nextSnoozeWakeAfter } from "./threadListLayout.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { hasUnseenCompletion, resolveThreadListRowStatus } from "./threadStatus.ts";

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
    for (const thread of threads) {
      if (thread.settledOverride === "settled" || effectiveSnoozed(thread, clock)) continue;
      if (needsYou(thread)) waiting.push(thread);
      else if (
        hasUnseenCompletion(thread) &&
        resolveThreadListRowStatus(thread) === "ready" &&
        !queued?.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)))
      )
        finished.push(thread);
    }
    waiting.sort((left, right) => waitingSince(left) - waitingSince(right));
    finished.sort((left, right) => finishedAt(right) - finishedAt(left));
    return { waiting, finished };
  });
  const group = (name: "waiting" | "finished") =>
    Atom.make((get) => get(inbox)[name]).pipe(
      Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
      Atom.withLabel(`needs-you-${name}`),
    );
  return { threadsNeedingYouAtom: group("waiting"), finishedUnreadThreadsAtom: group("finished") };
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

type InboxView = { getBoundingClientRect(): { top: number; bottom: number } };

// Keep the space lost on either side of the editor until it closes. Measure within the
// list so scrolling and the keyboard moving the viewport never pull the user back.
export function anchorInboxRow(list: InboxView, card: InboxView) {
  const space = (list: InboxView) => {
    const outer = list.getBoundingClientRect();
    const inner = card.getBoundingClientRect();
    return { above: inner.top - outer.top, below: outer.bottom - inner.bottom };
  };
  const initial = space(list);
  return (list: InboxView) => {
    const current = space(list);
    return {
      paddingTop: Math.max(0, initial.above - current.above),
      paddingBottom: Math.max(0, initial.below - current.below),
    };
  };
}

/** The active inbox row. `jumpedTo` asks the client to bring a newly active row into view. */
export interface InboxOpenRow {
  readonly keys: ReadonlyArray<string>;
  /** Notifications already shown during this visit, including ones an undo can bring back. */
  readonly seen: ReadonlyMap<string, string>;
  /** Undefined until a row opens, null once the user closed it. */
  readonly open: string | null | undefined;
  readonly jumpedTo: string | null;
}

export const NO_OPEN_ROW: InboxOpenRow = {
  keys: [],
  seen: new Map(),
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
  if (keys.length === 0) return NO_OPEN_ROW;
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

  const hold = previous.open != null && rows.has(previous.open);
  const keys = hold ? previous.keys.filter((key) => rows.has(key)) : [...rows.keys()];
  // Append restored cards and rejected mobile replies without releasing unrelated arrivals.
  if (hold && keys.length < rows.size) {
    const shown = new Set(keys);
    for (const [key, { thread, waiting, stamp }] of rows) {
      if (shown.has(key)) continue;
      if (
        previous.seen.get(key) === stamp ||
        (!waiting &&
          composerErrors?.[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))])
      )
        keys.push(key);
    }
  }
  // Don't skip past a newly arrived question to expand the next finished thread.
  let row =
    !hold && waiting.length > 0 && previous.open != null
      ? { ...previous, keys, open: keys[0], jumpedTo: keys[0]! }
      : advanceInboxOpenRow(
          previous,
          keys,
          surface === "desktop" || waiting.length > 0 ? keys[0] : undefined,
        );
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
  const showNew = (): InboxOpenRow => {
    const shown = new Set(keys);
    const all = [...rows.keys()];
    const first = all.find((key) => !shown.has(key));
    return { ...row, keys: all, open: first, jumpedTo: first ?? null };
  };
  return {
    row,
    waiting: visible.filter((entry) => entry.waiting),
    finished: visible.filter((entry) => !entry.waiting),
    newCount: rows.size - keys.length,
    showNew,
  };
}
