import * as DateTime from "effect/DateTime";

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
