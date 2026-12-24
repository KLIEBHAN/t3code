import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

export interface PendingSettleEntry {
  readonly requestedSequence: number;
  readonly cancelled: Deferred.Deferred<void>;
}

export interface PendingSettleTracker<E> {
  readonly register: (threadId: ThreadId) => Effect.Effect<PendingSettleEntry, E>;
  readonly onDispatched: (
    command: OrchestrationV2ServerCommand,
    mutationSequence: number,
  ) => Effect.Effect<void>;
  readonly runGuarded: <A, E2, R>(
    threadId: ThreadId,
    entry: PendingSettleEntry,
    effect: Effect.Effect<A, E2, R>,
  ) => Effect.Effect<A | void, E2, R>;
}

/**
 * Tracks in-flight closeAfterRun requests (settle or archive) per thread so later user actions
 * (unsettle, snooze, pin) ordered after the request cancel it cleanly.
 */
export function createPendingSettleTracker<E>(orchestrator: {
  readonly getThreadEventSequence: (threadId: ThreadId) => Effect.Effect<number, E>;
}): PendingSettleTracker<E> {
  const pendingSettles = new Map<ThreadId, Set<PendingSettleEntry>>();
  const latestSupersedingSequence = new Map<ThreadId, number>();

  const register = Effect.fnUntraced(function* (threadId: ThreadId) {
    const requestedSequence = yield* orchestrator.getThreadEventSequence(threadId);
    const cancelled = yield* Deferred.make<void>();
    const entry: PendingSettleEntry = { requestedSequence, cancelled };
    if ((latestSupersedingSequence.get(threadId) ?? -1) > requestedSequence) {
      yield* Deferred.succeed(cancelled, undefined);
      return entry;
    }
    let pending = pendingSettles.get(threadId);
    if (pending === undefined) {
      pending = new Set();
      pendingSettles.set(threadId, pending);
    }
    pending.add(entry);
    return entry;
  });

  const unregister = (threadId: ThreadId, entry: PendingSettleEntry) =>
    Effect.sync(() => {
      const pending = pendingSettles.get(threadId);
      if (pending === undefined) return;
      pending.delete(entry);
      if (pending.size === 0) pendingSettles.delete(threadId);
    });

  const cancel = (threadId: ThreadId, mutationSequence: number) =>
    Effect.suspend(() => {
      const previous = latestSupersedingSequence.get(threadId) ?? -1;
      if (mutationSequence > previous) {
        latestSupersedingSequence.set(threadId, mutationSequence);
      }
      const pending = pendingSettles.get(threadId);
      if (pending === undefined) return Effect.void;
      const superseded: Array<PendingSettleEntry> = [];
      for (const entry of pending) {
        if (entry.requestedSequence < mutationSequence) {
          superseded.push(entry);
          pending.delete(entry);
        }
      }
      if (pending.size === 0) pendingSettles.delete(threadId);
      return Effect.forEach(superseded, (entry) => Deferred.succeed(entry.cancelled, undefined), {
        discard: true,
      });
    });

  const onDispatched = (command: OrchestrationV2ServerCommand, mutationSequence: number) => {
    if (
      command.type === "thread.unsettle" ||
      command.type === "thread.snooze" ||
      command.type === "thread.pin"
    ) {
      return cancel(command.threadId, mutationSequence);
    }
    if (command.type === "thread.delete") {
      return Effect.sync(() => {
        latestSupersedingSequence.delete(command.threadId);
      });
    }
    return Effect.void;
  };

  const runGuarded = <A, E2, R>(
    threadId: ThreadId,
    entry: PendingSettleEntry,
    effect: Effect.Effect<A, E2, R>,
  ): Effect.Effect<A | void, E2, R> =>
    Effect.raceFirst(Deferred.await(entry.cancelled), effect).pipe(
      Effect.ensuring(unregister(threadId, entry)),
    );

  return { register, onDispatched, runGuarded };
}
