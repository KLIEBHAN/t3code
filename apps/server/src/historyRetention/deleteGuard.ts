import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { isSettledIdle } from "./retentionPlan.ts";

const MAX_NESTING = 32;

/**
 * Whether a subagent thread the retention pass planned to delete is still as it planned it. The
 * orchestrator asks under the thread's locks, moments after the plan: the thread must still be
 * settled at `settledAt` and idle, take nothing along, and hang under threads that are deleted or
 * still settled and idle themselves. A thread above it on another machine is not known here.
 */
export const subagentDeleteStillPlanned = Effect.fn("HistoryRetention.subagentDeleteStillPlanned")(
  function* <E>(input: {
    readonly threadId: ThreadId;
    readonly settledAt: DateTime.Utc;
    /** The delete would take subagent threads or side chats along. */
    readonly cascades: boolean;
    readonly findThread: (threadId: ThreadId) => Effect.Effect<OrchestrationV2AppThread | null, E>;
    readonly hasActiveRun: (threadId: ThreadId) => Effect.Effect<boolean, E>;
  }): Effect.fn.Return<boolean, E> {
    const idle = Effect.fnUntraced(function* (thread: OrchestrationV2AppThread) {
      return isSettledIdle({
        title: thread.title,
        deleted: thread.deletedAt !== null,
        archived: thread.archivedAt !== null,
        pinned: thread.pinnedAt != null,
        snoozed: thread.snoozedUntil != null,
        running: yield* input.hasActiveRun(thread.id),
        settledAt:
          thread.settledOverride === "settled" && thread.settledAt !== null
            ? DateTime.formatIso(thread.settledAt)
            : null,
      });
    });
    const thread = yield* input.findThread(input.threadId);
    if (
      thread === null ||
      thread.lineage.relationshipToParent !== "subagent" ||
      input.cascades ||
      thread.settledAt === null ||
      DateTime.toEpochMillis(thread.settledAt) !== DateTime.toEpochMillis(input.settledAt) ||
      !(yield* idle(thread))
    ) {
      return false;
    }
    const above = new Set<ThreadId>([thread.lineage.rootThreadId]);
    let parentThreadId = thread.lineage.parentThreadId;
    for (let depth = 0; parentThreadId !== null && depth < MAX_NESTING; depth += 1) {
      above.add(parentThreadId);
      parentThreadId = (yield* input.findThread(parentThreadId))?.lineage.parentThreadId ?? null;
    }
    above.delete(thread.id);
    for (const threadId of above) {
      const ancestor = yield* input.findThread(threadId);
      if (ancestor !== null && ancestor.deletedAt === null && !(yield* idle(ancestor))) {
        return false;
      }
    }
    return true;
  },
);
