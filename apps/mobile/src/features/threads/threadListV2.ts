import { partitionThreadList } from "@t3tools/client-runtime/state/thread-list";
import {
  filterSearchableThreads,
  threadSearchSubject,
} from "@t3tools/client-runtime/state/thread-search";
import {
  compareThreadsByRecentAccess,
  foldSearchQuery,
  RECENT_THREAD_LIMIT,
} from "@t3tools/shared/paletteSearch";

import {
  resolveThreadListWokeAt,
  type buildThreadListItems,
  type ThreadListLayout,
} from "./threadList";

type LayoutInput = Parameters<typeof buildThreadListItems>[0];

// Fork: only replace the upstream list when an empty search has another thread in scope.
// Pass the local opens version through the call so the React Compiler observes changes
// even before the server sends a new shell.
export function recentThreadListLayout(
  input: Pick<
    LayoutInput,
    | "threads"
    | "environmentId"
    | "searchQuery"
    | "now"
    | "selectedThreadKey"
    | "settlementEnvironmentIds"
    | "snoozeEnvironmentIds"
    | "queuedThreadKeys"
  > & {
    readonly projectRefs?: LayoutInput["projectRefs"];
    readonly searchActive: boolean;
  },
  _opensVersion: number,
): ThreadListLayout | null {
  if (!input.searchActive || foldSearchQuery(input.searchQuery).length > 0) return null;

  const partition = partitionThreadList({
    threads: input.threads,
    environmentId: input.environmentId,
    scopedProjectKeys: input.projectRefs
      ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
      : null,
    settlementEnvironmentIds: input.settlementEnvironmentIds,
    snoozeEnvironmentIds: input.snoozeEnvironmentIds,
    queuedThreadKeys: input.queuedThreadKeys,
    now: input.now,
  });
  const recent = filterSearchableThreads(partition.searchableThreads)
    .filter((thread) => `${thread.environmentId}:${thread.id}` !== input.selectedThreadKey)
    .sort((left, right) =>
      compareThreadsByRecentAccess(
        threadSearchSubject(left, null),
        threadSearchSubject(right, null),
      ),
    )
    .slice(0, RECENT_THREAD_LIMIT);
  if (recent.length === 0) return null;

  // Match upstream's flat search rows, retaining each result's shelf appearance.
  const slim = new Set([...partition.snoozedThreads, ...partition.settledThreads]);
  const snoozed = new Set(partition.snoozedThreads);
  const pinned = new Set(partition.pinnedThreads);
  return {
    items: recent.map((thread, index) => ({
      thread,
      variant: slim.has(thread) ? "slim" : "card",
      snoozed: snoozed.has(thread),
      pinned: pinned.has(thread),
      wokeAt: slim.has(thread) ? null : resolveThreadListWokeAt(thread, { now: input.now }),
      isLast: index === recent.length - 1,
    })),
    hiddenSettledCount: 0,
    listedSettledThreads: [],
    workingCount: 0,
    workingShelfHeaderIndex: null,
    snoozedCount: 0,
    snoozedShelfHeaderIndex: null,
    settledCount: 0,
    settledShelfHeaderIndex: null,
    nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
    contentOnlyThreadKeys: new Set(),
  };
}
