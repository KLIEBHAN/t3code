import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapter["Service"];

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

it.layer(layerTest)("OrchestrationV2 closeAfterRun cancellation (fork)", (it) => {
  it.effect.each(
    (["settle", "archive"] as const).flatMap((close) => [
      { close, name: "unsettle on an already-active thread", action: "unsettle" as const },
      { close, name: "snooze", action: "snooze" as const },
      { close, name: "pin", action: "pin" as const },
    ]),
  )("cancels a pending $close when the agent later dispatches $name", ({ close, action }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make(`runtime-layer-${close}-cancel-${action}-project`);
      const threadId = ThreadId.make(`runtime-layer-${close}-cancel-${action}-thread`);

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: `${close} then ${action}`,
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

      const result = yield* threadManagement.closeThread({
        action: close,
        threadId,
        commandId: CommandId.make(`${threadId}:${close}`),
        byOwnAgent: true,
      });
      assert.deepEqual(
        result,
        close === "archive" ? { archivesWhenTurnEnds: true } : { settlesWhenTurnEnds: true },
      );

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
      assert.isNull(shell?.archivedAt ?? null);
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
        yield* threadManagement.closeThread({
          action: "settle",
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
        yield* threadManagement.closeThread({
          action: "settle",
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

  // Fork: history retention deletes a subagent thread only as it planned it.
  it.effect("a delete for a thread settled at a given time leaves one that changed since", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const settledAt = DateTime.subtract(now, { days: 15 });
      const mainId = ThreadId.make("runtime-delete-settled-main");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("runtime-delete-settled-create"),
        createdBy: "user",
        creationSource: "web",
        threadId: mainId,
        projectId: ProjectId.make("runtime-delete-settled-project"),
        title: "Main",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const created = (yield* orchestrator.getThreadProjection(mainId)).thread;
      type Thread = typeof created;
      const settled = { settledOverride: "settled" as const, settledAt };
      const threadCreated = (name: string, extra: Partial<Thread>) => {
        const id = ThreadId.make(`runtime-delete-settled-${name}`);
        return {
          id: EventId.make(`runtime-delete-settled-${name}-created`),
          type: "thread.created" as const,
          threadId: id,
          occurredAt: now,
          payload: {
            ...created,
            id,
            ...settled,
            lineage: { parentThreadId: null, rootThreadId: id, relationshipToParent: null },
            ...extra,
          },
        };
      };
      const under = (parent: string, main = parent) => ({
        creationSource: "provider" as const,
        lineage: {
          parentThreadId: ThreadId.make(`runtime-delete-settled-${parent}`),
          rootThreadId: ThreadId.make(`runtime-delete-settled-${main}`),
          relationshipToParent: "subagent" as const,
        },
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("runtime-delete-settled-main-settled"),
            type: "thread.settled",
            threadId: mainId,
            occurredAt: now,
            payload: { ...created, ...settled },
          },
          threadCreated("idle", under("main")),
          threadCreated("resettled", {
            ...under("main"),
            settledAt: DateTime.subtract(now, { days: 1 }),
          }),
          threadCreated("continued", {
            ...under("main"),
            settledOverride: "active",
            settledAt: null,
          }),
          threadCreated("pinned", { ...under("main"), pinnedAt: now }),
          threadCreated("renamed", { ...under("main"), title: "Dauerthread: Wartung" }),
          threadCreated("with-child", under("main")),
          threadCreated("child", under("with-child", "main")),
          threadCreated("pinned-main", { pinnedAt: now }),
          threadCreated("under-pinned-main", under("pinned-main")),
          threadCreated("open-main", { settledOverride: "active", settledAt: null }),
          threadCreated("under-open-main", under("open-main")),
          threadCreated("deleted-main", { deletedAt: now }),
          threadCreated("orphan", under("deleted-main")),
          threadCreated("pinned-fork", {
            lineage: {
              parentThreadId: ThreadId.make("runtime-delete-settled-deleted-main"),
              rootThreadId: ThreadId.make("runtime-delete-settled-deleted-main"),
              relationshipToParent: null,
            },
            pinnedAt: now,
          }),
          threadCreated("under-pinned-fork", under("pinned-fork", "deleted-main")),
        ],
      });

      const deletedAfterDelete = Effect.fn("test.deletedAfterDelete")(function* (name: string) {
        const threadId = ThreadId.make(`runtime-delete-settled-${name}`);
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make(`runtime-delete-settled-delete-${name}`),
          threadId,
          onlyIfSettledAt: settledAt,
        });
        return (yield* orchestrator.getThreadProjection(threadId)).thread.deletedAt !== null;
      });

      assert.deepEqual(
        yield* Effect.forEach(
          [
            "main",
            "idle",
            "resettled",
            "continued",
            "pinned",
            "renamed",
            "with-child",
            "child",
            "under-pinned-main",
            "under-open-main",
            "under-pinned-fork",
            "orphan",
          ],
          (name) => deletedAfterDelete(name).pipe(Effect.map((deleted) => [name, deleted])),
        ),
        [
          // onlyIfSettledAt never deletes a non-subagent main thread.
          ["main", false],
          ["idle", true],
          ["resettled", false],
          ["continued", false],
          ["pinned", false],
          // A standing thread keeps its history whatever it hangs under.
          ["renamed", false],
          // Deleting it would take its own subagent thread along.
          ["with-child", false],
          ["child", true],
          // The thread above it no longer qualifies, however the thread itself looks.
          ["under-pinned-main", false],
          ["under-open-main", false],
          // A pinned living fork still protects its subagent even after the main thread was deleted.
          ["under-pinned-fork", false],
          // A deleted thread above it protects nothing.
          ["orphan", true],
        ],
      );
    }),
  );
});
