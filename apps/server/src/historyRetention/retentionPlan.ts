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
  readonly parentThreadId: string | null;
  readonly rootThreadId: string | null;
  /** The thread whose history this run fork shows without copying it. */
  readonly forkSourceThreadId: string | null;
}

/**
 * The threads whose history may shrink: settled and unchanged since before `beforeMs` and neither
 * archived, pinned, snoozed, running, nor a standing thread. A thread waits for every thread above
 * it, and a thread a remaining run fork still shows stays whole.
 */
export function threadsPastRetention<Thread extends RetentionThread>(
  threads: ReadonlyArray<Thread>,
  beforeMs: number,
): ReadonlyArray<Thread> {
  const byId = new Map(threads.map((thread) => [thread.threadId, thread]));
  const settledLongAgo = (thread: RetentionThread) =>
    !thread.deleted &&
    !thread.archived &&
    !thread.pinned &&
    !thread.snoozed &&
    !thread.running &&
    !thread.title.startsWith(STANDING_THREAD_TITLE_PREFIX) &&
    thread.settledAt !== null &&
    Date.parse(thread.settledAt) < beforeMs &&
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
  return threads.filter((thread) => past.has(thread.threadId));
}
