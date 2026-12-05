import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProjectionReplay from "./testkit/ProjectionReplay.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const projectionStore = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provide(layerDatabase),
);
const eventStore = EventStore.layer.pipe(Layer.provide(layerDatabase));
const layerTest = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      projectionStore,
      eventStore,
      ProjectionReplay.layer.pipe(
        Layer.provide(Layer.mergeAll(layerDatabase, eventStore, projectionStore)),
      ),
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "settle-cancel-fork" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);

it.layer(layerTest)("OrchestrationV2 settleAfterRun cancellation (fork)", (it) => {
  it.effect.each([
    { name: "unsettle on an already-active thread", action: "unsettle" as const },
    { name: "snooze", action: "snooze" as const },
    { name: "pin", action: "pin" as const },
  ])("cancels a pending settleAfterRun when the agent later dispatches $name", ({ action }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make(`runtime-layer-settle-cancel-${action}-project`);
      const threadId = ThreadId.make(`runtime-layer-settle-cancel-${action}-thread`);

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: `Settle then ${action}`,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: `/tmp/${threadId}`,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:message`),
        threadId,
        messageId: MessageId.make(`${threadId}:message`),
        text: "Settle, then reconsider in the same turn.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      if (action === "unsettle") {
        // Pin active after message.dispatch (which clears settledOverride) so the tested
        // unsettle hits Orchestrator's alreadyPinnedActive branch and leaves unsettledAt unchanged.
        yield* threadManagement.dispatch({
          type: "thread.unsettle",
          commandId: CommandId.make(`${threadId}:pre-unsettle`),
          threadId,
          reason: "user",
        });
        assert.equal((yield* orchestrator.getThreadShell(threadId))?.settledOverride, "active");
        yield* TestClock.adjust("1 second");
      }
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0];
      if (run === undefined) return yield* Effect.die(new Error("Run missing."));

      const result = yield* threadManagement.settleThread({
        threadId,
        commandId: CommandId.make(`${threadId}:settle`),
        byOwnAgent: true,
      });
      assert.deepEqual(result, { settlesWhenTurnEnds: true });

      const snoozedUntil = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 2 }));
      if (action === "unsettle") {
        yield* threadManagement.dispatch({
          type: "thread.unsettle",
          commandId: CommandId.make(`${threadId}:later-unsettle`),
          threadId,
          reason: "user",
        });
      } else if (action === "snooze") {
        yield* threadManagement.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make(`${threadId}:later-snooze`),
          threadId,
          snoozedUntil,
        });
      } else {
        yield* threadManagement.dispatch({
          type: "thread.pin",
          commandId: CommandId.make(`${threadId}:later-pin`),
          threadId,
        });
      }

      const completed = yield* orchestrator
        .streamStoredEventsFrom({
          threadId,
          afterSequence: yield* orchestrator.getThreadEventSequence(threadId),
          eventType: "run.updated",
        })
        .pipe(Stream.runHead, Effect.forkChild);
      const now = yield* DateTime.now;
      yield* eventSink.write({
        commandId: CommandId.make(`${threadId}:completed`),
        events: [
          {
            id: EventId.make(`${threadId}:completed`),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      yield* Fiber.join(completed);

      const shell = yield* orchestrator.getThreadShell(threadId);
      assert.notEqual(shell?.settledOverride, "settled");
      if (action === "snooze") {
        assert.isNotNull(shell?.snoozedUntil ?? null);
      } else if (action === "pin") {
        assert.isNotNull(shell?.pinnedAt ?? null);
      }
    }),
  );

  it.effect(
    "allows same-millisecond re-settling after unsettle and ignores replayed unsettle retries",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadManagement = yield* ThreadManagementService.ThreadManagementService;
        const projectId = ProjectId.make("runtime-layer-settle-unsettle-resettle-project");
        const threadId = ThreadId.make("runtime-layer-settle-unsettle-resettle-thread");

        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId,
          title: "Settle unsettle settle",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: `/tmp/${threadId}`,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:message`),
          threadId,
          messageId: MessageId.make(`${threadId}:message`),
          text: "Settle, unsettle, then settle again.",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
        const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0];
        if (run === undefined) return yield* Effect.die(new Error("Run missing."));

        const unsettleCommandId = CommandId.make(`${threadId}:unsettle`);
        yield* threadManagement.settleThread({
          threadId,
          commandId: CommandId.make(`${threadId}:settle-1`),
          byOwnAgent: true,
        });
        yield* threadManagement.dispatch({
          type: "thread.unsettle",
          commandId: unsettleCommandId,
          threadId,
          reason: "user",
        });
        // Same TestClock tick (no clock advance): second settle must still win by sequence order.
        const settled = yield* orchestrator
          .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "thread.settled" })
          .pipe(Stream.runHead, Effect.forkChild);
        yield* threadManagement.settleThread({
          threadId,
          commandId: CommandId.make(`${threadId}:settle-2`),
          byOwnAgent: true,
        });
        // Replaying the earlier unsettle commandId must not cancel the later settle.
        yield* threadManagement.dispatch({
          type: "thread.unsettle",
          commandId: unsettleCommandId,
          threadId,
          reason: "user",
        });

        const now = yield* DateTime.now;
        yield* eventSink.write({
          commandId: CommandId.make(`${threadId}:completed`),
          events: [
            {
              id: EventId.make(`${threadId}:completed`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", startedAt: now, completedAt: now },
            },
          ],
        });
        yield* Fiber.join(settled);

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(projection.thread.settledOverride, "settled");
      }),
  );
});
