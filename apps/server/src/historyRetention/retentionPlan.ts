/** The owner's long-lived threads carry this title prefix and keep their whole history. */
const STANDING_THREAD_TITLE_PREFIX = "Dauerthread: ";
const MAX_NESTING = 32;

export interface RetentionThread {
  readonly threadId: string;
  readonly title: string;
  readonly deleted: boolean;
  readonly archived: boolean;
  /** When the thread was settled, as stored; null while it is not settled. */
  readonly settledAt: string | null;
  /** When the thread row last changed. */
  readonly updatedAt: string;
  readonly pinned: boolean;
  readonly snoozed: boolean;
  /** A run of the thread is queued or in progress. */
  readonly running: boolean;
  readonly subagent: boolean;
  readonly parentThreadId: string | null;
  readonly rootThreadId: string | null;
  /** The thread whose history this run fork shows without copying it. */
  readonly forkSourceThreadId: string | null;
}

/**
 * Settled, and in no state that keeps a thread's history whole however long ago that was. The
 * plan and the check before a delete (`deleteGuard.ts`) share it.
 */
export const isSettledIdle = (
  thread: Pick<
    RetentionThread,
    "title" | "deleted" | "archived" | "pinned" | "snoozed" | "running" | "settledAt"
  >,
) =>
  !thread.deleted &&
  !thread.archived &&
  !thread.pinned &&
  !thread.snoozed &&
  !thread.running &&
  !thread.title.startsWith(STANDING_THREAD_TITLE_PREFIX) &&
  thread.settledAt !== null;

/**
 * `trim`: threads settled and unchanged since before `beforeMs` that nothing protects. `remove`:
 * their subagent threads, and settled ones of deleted threads, children before parents. FORK.md
 * has the rules.
 */
export function planRetention<Thread extends RetentionThread>(
  threads: ReadonlyArray<Thread>,
  beforeMs: number,
): { readonly trim: ReadonlyArray<Thread>; readonly remove: ReadonlyArray<Thread> } {
  const byId = new Map(threads.map((thread) => [thread.threadId, thread]));
  const known = (threadId: string | null) => (threadId === null ? undefined : byId.get(threadId));
  const settledLongAgo = (thread: RetentionThread) =>
    isSettledIdle(thread) &&
    Date.parse(thread.settledAt ?? "") < beforeMs &&
    // Auto-settle dates a settlement back to the thread's last activity, so a thread settled
    // today can carry a date from weeks ago. Settling changes the row.
    Date.parse(thread.updatedAt) < beforeMs;
  // The main thread and every parent on the way to it: a fork carries its source's main thread,
  // so a thread under a fork has the fork above it too. A deleted thread protects nothing.
  const waitsForOneAbove = (thread: RetentionThread) => {
    const above = new Set<string>();
    if (thread.rootThreadId !== null) above.add(thread.rootThreadId);
    let parentThreadId = thread.parentThreadId;
    for (let depth = 0; parentThreadId !== null && depth < MAX_NESTING; depth += 1) {
      above.add(parentThreadId);
      parentThreadId = byId.get(parentThreadId)?.parentThreadId ?? null;
    }
    above.delete(thread.threadId);
    return [...above].some((threadId) => {
      const ancestor = byId.get(threadId);
      return ancestor !== undefined && !ancestor.deleted && !settledLongAgo(ancestor);
    });
  };

  const past = new Set<string>();
  for (const thread of threads) {
    if (settledLongAgo(thread) && !waitsForOneAbove(thread)) past.add(thread.threadId);
  }
  // Each round moves one step up a chain of forks.
  for (let changed = true; changed;) {
    changed = false;
    for (const thread of threads) {
      if (thread.deleted || thread.forkSourceThreadId === null || past.has(thread.threadId)) {
        continue;
      }
      changed = past.delete(thread.forkSourceThreadId) || changed;
    }
  }

  const removable = new Set<string>();
  for (const thread of threads) {
    if (!thread.subagent || !isSettledIdle(thread)) continue;
    const main = thread.rootThreadId === thread.threadId ? undefined : known(thread.rootThreadId);
    const orphaned = main?.deleted === true || known(thread.parentThreadId)?.deleted === true;
    // A main thread on another machine is unknown here; its subagent threads are only trimmed.
    const expired = past.has(thread.threadId) && main !== undefined && past.has(main.threadId);
    if (orphaned || expired) removable.add(thread.threadId);
  }
  // Deleting a thread takes its children along, so one with a child that stays is trimmed
  // instead; each round moves one step up a chain of nested subagents.
  for (let changed = true; changed;) {
    changed = false;
    for (const thread of threads) {
      if (thread.deleted || thread.parentThreadId === null || removable.has(thread.threadId)) {
        continue;
      }
      changed = removable.delete(thread.parentThreadId) || changed;
    }
  }
  const nesting = (thread: RetentionThread) => {
    let depth = 0;
    let parent = known(thread.parentThreadId);
    while (parent !== undefined && removable.has(parent.threadId) && depth < MAX_NESTING) {
      depth += 1;
      parent = known(parent.parentThreadId);
    }
    return depth;
  };
  return {
    trim: threads.filter((thread) => past.has(thread.threadId) && !removable.has(thread.threadId)),
    remove: threads
      .filter((thread) => removable.has(thread.threadId))
      .map((thread) => ({ thread, depth: nesting(thread) }))
      .sort((left, right) => right.depth - left.depth)
      .map(({ thread }) => thread),
  };
}
