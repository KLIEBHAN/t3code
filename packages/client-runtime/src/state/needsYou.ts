import * as DateTime from "effect/DateTime";

import type { EnvironmentThreadShell } from "./models.ts";

type NeedsYouThread = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingUserInputAt"
  | "updatedAt"
> & { readonly source: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest"> };

function waitingSince(thread: NeedsYouThread): number {
  const { pendingRuntimeRequest } = thread.source;
  return pendingRuntimeRequest == null
    ? Date.parse(thread.pendingUserInputAt ?? thread.updatedAt)
    : DateTime.toEpochMillis(pendingRuntimeRequest.createdAt);
}

/** Threads with a question or approval only the user can clear, the longest wait first. */
export function threadsNeedingYou<T extends NeedsYouThread>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return threads
    .filter(
      (thread) =>
        thread.hasPendingApprovals ||
        thread.hasPendingUserInput ||
        thread.pendingSubagentRequest != null,
    )
    .sort((left, right) => waitingSince(left) - waitingSince(right));
}
