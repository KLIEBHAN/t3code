import { assert, it } from "@effect/vitest";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { createPendingSettleTracker } from "./pendingSettleTracker.fork.ts";

const threadId = ThreadId.make("thread:pending-settle");
const commandId = CommandId.make("cmd:pending-settle");
const unsettle = { type: "thread.unsettle", threadId, commandId, reason: "user" } as const;

it.effect.each([
  unsettle,
  { type: "thread.snooze", threadId, commandId, snoozedUntil: "2026-12-01T09:00:00.000Z" },
  { type: "thread.pin", threadId, commandId },
] as const)("$type cancels only earlier pending settles", (command) =>
  Effect.gen(function* () {
    let sequence = 4;
    const tracker = createPendingSettleTracker({
      getThreadEventSequence: () => Effect.succeed(sequence),
    });
    const earlier = yield* tracker.register(threadId);
    const started = yield* Deferred.make<void>();
    const waiting = yield* tracker
      .runGuarded(
        threadId,
        earlier,
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(started);

    // A replay or a delayed dispatch callback can arrive after the next settle request.
    sequence = 5;
    const current = yield* tracker.register(threadId);
    yield* tracker.onDispatched(command, sequence);
    assert.isTrue(yield* Deferred.isDone(earlier.cancelled));
    yield* Fiber.join(waiting);
    assert.isFalse(yield* Deferred.isDone(current.cancelled));
    assert.equal(
      yield* tracker.runGuarded(threadId, current, Effect.succeed("settled")),
      "settled",
    );
  }),
);
