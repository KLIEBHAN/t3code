import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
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
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as UserQuestions from "./UserQuestions.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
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
const layerTest = UserQuestions.layer.pipe(
  Layer.provideMerge(ThreadManagementService.layer),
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
        { name: "user-questions" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);

const questions = [
  {
    header: "Release",
    question: "Ship the release now?",
    options: [{ label: "Ship", description: "Users get it today." }, { label: "Hold" }],
  },
];

it.layer(layerTest)("UserQuestions", (it) => {
  it.effect("keeps a question open without holding the run and sends its answer as a message", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const userQuestions = yield* UserQuestions.UserQuestions;
      const threadId = ThreadId.make("user-questions-thread");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make("user-questions-project"),
        title: "Release",
        modelSelection: { instanceId, model: "gpt-5.1-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: `/tmp/${threadId}`,
      });
      const ask = userQuestions.ask({
        threadId,
        providerInstanceId: instanceId,
        requestKey: "ship",
        questions,
      });
      assert.equal((yield* Effect.flip(ask))._tag, "UserQuestionNoActiveRunError");

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:message`),
        threadId,
        messageId: MessageId.make(`${threadId}:message`),
        text: "Prepare the release.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      const requestId = yield* ask;
      // A retried tool call must not leave a second card.
      assert.equal(yield* ask, requestId);

      const shell = yield* orchestrator.getThreadShell(threadId);
      assert.deepInclude(shell?.pendingRuntimeRequest, {
        id: requestId,
        kind: "user_input",
        blocking: false,
      });
      const asked = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(asked.runtimeRequests, 1);
      assert.notEqual(asked.runs[0]?.status, "waiting");

      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:answer`),
        threadId,
        requestId,
        answers: { "0": "Ship" },
      });
      const answered = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(answered.runtimeRequests[0]?.status, "resolved");
      assert.equal(
        answered.messages.findLast((message) => message.role === "user")?.text,
        "Ship the release now?\nShip",
      );
      assert.isNull((yield* orchestrator.getThreadShell(threadId))?.pendingRuntimeRequest);
    }),
  );
});
