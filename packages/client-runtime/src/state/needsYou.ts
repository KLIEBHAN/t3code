import * as DateTime from "effect/DateTime";

import { composerRunsDraftLocally } from "./composerDispatch.ts";
import { arrayElementsEqual } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { hasUnseenCompletion, resolveThreadListRowStatus } from "./threadStatus.ts";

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

/** Threads with a question or approval only the user can clear, the longest wait first. */
export const threadsNeedingYou = (
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> =>
  threads.filter(needsYou).sort((left, right) => waitingSince(left) - waitingSince(right));

const finishedAt = ({ latestRun }: EnvironmentThreadShell) =>
  Date.parse(latestRun?.completedAt ?? "");

/** Threads the list marks Done: finished since the user last looked, the latest first. */
export const finishedUnreadThreads = (
  threads: ReadonlyArray<EnvironmentThreadShell>,
  now: string,
): ReadonlyArray<EnvironmentThreadShell> =>
  threads
    .filter(
      (thread) =>
        hasUnseenCompletion(thread) &&
        resolveThreadListRowStatus(thread) === "ready" &&
        thread.settledOverride !== "settled" &&
        !effectiveSnoozed(thread, { now }),
    )
    .sort((left, right) => finishedAt(right) - finishedAt(left));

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

/** The inbox's one open row. `jumpedTo` is the row that opened because the one before it was done. */
export interface InboxOpenRow {
  readonly keys: ReadonlyArray<string>;
  /** Undefined until a row opens, null once the user closed it. */
  readonly open: string | null | undefined;
  readonly jumpedTo: string | null;
}

export const NO_OPEN_ROW: InboxOpenRow = { keys: [], open: undefined, jumpedTo: null };

/**
 * Once the open row leaves the list, the one after it opens, or the first if it was the last.
 * `opensItself` is the row that opens while none has been open yet.
 */
export function advanceInboxOpenRow(
  row: InboxOpenRow,
  keys: ReadonlyArray<string>,
  opensItself?: string,
): InboxOpenRow {
  if (arrayElementsEqual(row.keys, keys)) return row;
  const { open } = row;
  if (open === undefined) return { keys, open: opensItself, jumpedTo: null };
  if (open === null || keys.includes(open)) return { ...row, keys };
  const after = row.keys.slice(row.keys.indexOf(open) + 1);
  const next = after.find((key) => keys.includes(key)) ?? keys[0];
  return { keys, open: next, jumpedTo: next ?? null };
}
