import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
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

const makeLayer = () => {
  const layerDatabase = SqlitePersistence.layerMemory;
  const projectionStore = ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provide(layerDatabase),
  );
  const eventStore = EventStore.layer.pipe(Layer.provide(layerDatabase));
  return Layer.mergeAll(
    layerDatabase,
    projectionStore,
    eventStore,
    ProjectionReplay.layer.pipe(
      Layer.provide(Layer.mergeAll(layerDatabase, eventStore, projectionStore)),
    ),
    EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "stop-watch-fork" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
    ServerSettings.layerTest(),
    CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase)),
  );
};

const pullRequest = (number: number) => ({
  provider: SourceControlProviderKind.make("github"),
  host: "github.com",
  repository: "acme/app",
  number,
});

it.effect.each([false, true])(
  "a completed watch records whether it ended through Stop (stopped=%s)",
  (stopped) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const projectId = ProjectId.make(`project:stop-watch:${stopped}`);
      const threadId = ThreadId.make(`thread:stop-watch:${stopped}`);

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId,
        title: "Stop watch test",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: `/tmp/${threadId}`,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`${threadId}:watch`),
        threadId,
        ...pullRequest(7),
        watching: true,
        link: { url: "https://github.com/acme/app/pull/7", source: "agent" },
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:message`),
        threadId,
        messageId: MessageId.make(`${threadId}:message`),
        text: "watch",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make(`${threadId}:completed`),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: {
          ...run,
          providerThreadId: run.providerThreadId ?? ProviderThreadId.make("provider-thread:watch"),
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });

      yield* orchestrator.dispatch(
        stopped
          ? { type: "thread.stop", commandId: CommandId.make(`${threadId}:stop`), threadId }
          : {
              type: "thread.pull-request.watch",
              commandId: CommandId.make(`${threadId}:unwatch`),
              threadId,
              ...pullRequest(7),
              watching: false,
            },
      );

      const ended = (yield* orchestrator.getThreadProjection(threadId)).thread.pullRequests?.[0];
      assert.equal(ended?.endedWatch?.stoppedAt !== undefined, stopped);
    }).pipe(Effect.provide(makeLayer())),
);
