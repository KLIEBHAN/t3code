/** The owner's long-lived threads carry this title prefix and keep their whole history. */
const STANDING_THREAD_TITLE_PREFIX = "Dauerthread: ";

export interface RetentionThread {
  readonly threadId: string;
  readonly title: string;
  readonly deleted: boolean;
  readonly archived: boolean;
  /** When the thread was settled, as stored; null while it is not settled. */
  readonly settledAt: string | null;
  readonly pinned: boolean;
  readonly snoozed: boolean;
  /** A run of the thread is queued or in progress. */
  readonly running: boolean;
  readonly rootThreadId: string | null;
  /** The thread whose history this run fork shows without copying it. */
  readonly forkSourceThreadId: string | null;
}

/**
 * The threads whose history may shrink: settled before `settledBeforeMs` and neither archived,
 * pinned, snoozed, running, nor a standing thread. A thread under a main thread waits until that one
 * qualifies too, and a thread a remaining run fork still shows stays whole.
 */
export function threadsPastRetention<Thread extends RetentionThread>(
  threads: ReadonlyArray<Thread>,
  settledBeforeMs: number,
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
    Date.parse(thread.settledAt) < settledBeforeMs;

  const past = new Set<string>();
  for (const thread of threads) {
    if (!settledLongAgo(thread)) continue;
    const root =
      thread.rootThreadId === null || thread.rootThreadId === thread.threadId
        ? undefined
        : byId.get(thread.rootThreadId);
    // A deleted main thread protects nothing.
    if (root !== undefined && !root.deleted && !settledLongAgo(root)) continue;
    past.add(thread.threadId);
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
