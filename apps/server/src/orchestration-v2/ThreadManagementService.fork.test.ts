import { expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const layerReceiptsTest = CommandReceiptStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
);

it.effect.each(["thread.unsettle", "thread.snooze", "thread.pin"] as const)(
  "settleAfterRun cancels when %s is dispatched during the active run",
  (supersedingType) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make(`project:thread-management:cancel-${supersedingType}`);
      const threadId = ThreadId.make(`thread:thread-management:cancel-${supersedingType}`);
      const runId = RunId.make(`run:thread-management:cancel-${supersedingType}`);
      const subscribed = yield* Deferred.make<void>();
      const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      const run = {
        id: runId,
        ordinal: 1,
        status: "running" as OrchestrationV2Run["status"],
        userMessageId: MessageId.make("original"),
      };
      const dispatched: Array<string> = [];
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadEventSequence: () => Effect.succeed(0),
            restartContinuationPending: () => Effect.succeed(false),
            // A bounded read (the explicit-unsettle check) finds no events.
            streamStoredEventsFrom: (input) =>
              input?.throughSequence !== undefined
                ? Stream.empty
                : Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(Stream.fromQueue(events)),
                  ),
            getThreadRecords: () =>
              Effect.sync(
                () =>
                  ({
                    thread: {
                      id: threadId,
                      projectId,
                      deletedAt: null,
                      settledOverride: "active",
                      unsettledAt: null,
                      snoozedAt: null,
                      pinnedAt: null,
                    },
                    runs: [run],
                    messages: [{ id: MessageId.make("original"), runId, role: "user" as const }],
                    turnItems: [],
                  }) as unknown as OrchestrationV2ThreadProjection,
              ),
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command.type);
                return { sequence: 1, storedEvents: [] } as never;
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      const fiber = yield* service
        .settleAfterRun({ projectId, threadId, runId })
        .pipe(Effect.forkChild);
      yield* Deferred.await(subscribed);

      if (supersedingType === "thread.unsettle") {
        yield* service.dispatch({
          type: "thread.unsettle",
          commandId: CommandId.make("cmd:unsettle"),
          threadId,
          reason: "user",
        });
      } else if (supersedingType === "thread.snooze") {
        yield* service.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make("cmd:snooze"),
          threadId,
          snoozedUntil: "2026-12-01T09:00:00.000Z",
        });
      } else {
        yield* service.dispatch({
          type: "thread.pin",
          commandId: CommandId.make("cmd:pin"),
          threadId,
        });
      }

      run.status = "completed";
      yield* Queue.offer(events, {
        sequence: 1,
        event: { type: "run.updated", threadId, payload: run },
      } as unknown as OrchestrationV2StoredEvent);
      yield* Fiber.join(fiber);
      expect(dispatched).toEqual([supersedingType]);
    }),
);

it.effect(
  "settleAfterRun preserves a settle registered at or after the mutation sequence when a replay or late tap runs",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:thread-management:sequence-order");
      const threadId = ThreadId.make("thread:thread-management:sequence-order");
      const runId = RunId.make("run:thread-management:sequence-order");
      const subscribed = yield* Deferred.make<void>();
      const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      const run = {
        id: runId,
        ordinal: 1,
        status: "running" as OrchestrationV2Run["status"],
        userMessageId: MessageId.make("original"),
      };
      let currentSequence = 5;
      const dispatched: Array<string> = [];
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadEventSequence: () => Effect.sync(() => currentSequence),
            restartContinuationPending: () => Effect.succeed(false),
            streamStoredEventsFrom: (input) =>
              input?.throughSequence !== undefined
                ? Stream.empty
                : Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(Stream.fromQueue(events)),
                  ),
            getThreadRecords: () =>
              Effect.sync(
                () =>
                  ({
                    thread: { id: threadId, projectId, deletedAt: null },
                    runs: [run],
                    messages: [{ id: MessageId.make("original"), runId, role: "user" as const }],
                    turnItems: [],
                  }) as unknown as OrchestrationV2ThreadProjection,
              ),
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command.type);
                if (command.type === "thread.unsettle") {
                  // Simulate a replay returning the earlier committed sequence (5), not a newer one.
                  return { sequence: 5, storedEvents: [], replayed: true } as never;
                }
                currentSequence += 1;
                return { sequence: currentSequence, storedEvents: [] } as never;
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      const fiber = yield* service
        .settleAfterRun({ projectId, threadId, runId })
        .pipe(Effect.forkChild);
      yield* Deferred.await(subscribed);

      // Replayed unsettle from sequence 5 must not cancel a settle registered at sequence 5.
      yield* service.dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make("cmd:unsettle-replay"),
        threadId,
        reason: "user",
      });

      run.status = "completed";
      yield* Queue.offer(events, {
        sequence: 6,
        event: { type: "run.updated", threadId, payload: run },
      } as unknown as OrchestrationV2StoredEvent);
      yield* Fiber.join(fiber);
      expect(dispatched).toEqual(["thread.unsettle", "thread.settle"]);
    }),
);
