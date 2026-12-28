import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ForkDeviceUpdateError,
  type ForkDeviceUpdateAction,
  type ForkDeviceUpdates as ForkDeviceUpdatesReport,
} from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ForkDeviceUpdates from "../../../forkDeviceUpdates.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ForkUpdatesHandlers from "./handlers.ts";
import { ForkUpdatesToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:fork-updates");
const threadId = ThreadId.make("thread:fork-updates");
const projectId = ProjectId.make("project:fork-updates");
const runId = RunId.make("run:fork-updates");

const sampleReport: ForkDeviceUpdatesReport = {
  reportedAt: "2026-12-28T18:00:00Z",
  mac: {
    installed: { commit: "a".repeat(40), version: "0.1.19", pullRequests: [127] },
    staged: { commit: "b".repeat(40), version: "0.1.19", pullRequests: [128, 127] },
  },
  iphone: {
    installed: {
      commit: "a".repeat(40),
      version: "2.6.3",
      pullRequests: [127],
      profileExpiresAt: "2027-01-02T18:00:00Z",
    },
    staged: null,
  },
  control: {
    availableActions: ["check", "install_mac", "install_iphone"],
    activeAction: null,
    activeDetail: null,
    lastResult: null,
  },
};

const makeLayer = (options?: {
  readonly runtimeMode?: "full-access" | "approval-required";
  readonly runImpl?: ForkDeviceUpdates.ForkDeviceUpdates["Service"]["run"];
}) => {
  const runtimeMode = options?.runtimeMode ?? "full-access";
  const seedState = Layer.effectDiscard(
    Effect.gen(function* () {
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      yield* projectStore.apply({
        sequence: 1,
        eventId: EventId.make("seed:project:fork-updates"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-10-18T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Fork Updates",
          workspaceRoot: "/workspace/fork-updates",
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-10-18T00:00:00.000Z",
          updatedAt: "2026-10-18T00:00:00.000Z",
        },
      });
      const eventSink = yield* EventSink.EventSinkV2;
      const shell = { ...liveThreadShell(threadId), projectId, runtimeMode };
      const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make("seed:thread:fork-updates"),
          type: "thread.created",
          threadId,
          occurredAt: DateTime.makeUnsafe(0),
          payload: idleThreadProjection(shell).thread,
        },
        {
          id: EventId.make("seed:run:fork-updates"),
          type: "run.created",
          threadId,
          runId,
          occurredAt: DateTime.makeUnsafe(0),
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId: ProviderInstanceId.make("codex"),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            providerThreadId: null,
            userMessageId: MessageId.make("msg:fork-updates:1"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            requestedAt: DateTime.makeUnsafe(0),
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ];
      yield* eventSink.write({ events });
    }),
  );

  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-fork-updates-",
    name: "mcp-fork-updates",
    environmentDescriptor: {
      environmentId,
      label: "Mac mini",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.1.19",
      capabilities: { repositoryIdentity: false },
    },
  });
  const layerSupport = seedState.pipe(Layer.provideMerge(layerBase));
  const layerUpdates = Layer.succeed(
    ForkDeviceUpdates.ForkDeviceUpdates,
    ForkDeviceUpdates.ForkDeviceUpdates.of({
      read: Effect.succeed(sampleReport),
      run:
        options?.runImpl ??
        (({ action }) =>
          Effect.succeed({
            started: true,
            status: "started" as const,
            message: `Started ${action}.`,
          })),
    }),
  );

  return McpToolAccess.HandlersLayer.layer(ForkUpdatesHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerSupport,
        layerUpdates,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "provider:fork-updates",
          thread: {
            threadId,
            providerSessionId: "provider:fork-updates",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
        }),
      ),
    ),
  );
};

it.effect("reads fork device updates and runs allowlisted actions for full-access callers", () => {
  const seenActions: ForkDeviceUpdateAction[] = [];
  return Effect.gen(function* () {
    const toolkit = yield* ForkUpdatesToolkit;
    const read = (yield* toolkit
      .handle("t3_fork_device_updates_read", {})
      .pipe(Stream.unwrap, Stream.runCollect)).at(-1);
    expect(read?.isFailure).toBe(false);
    expect(read?.result).toEqual({ report: sampleReport });

    const run = (yield* toolkit
      .handle("t3_fork_device_update_run", { action: "install_iphone" })
      .pipe(Stream.unwrap, Stream.runCollect)).at(-1);
    expect(run?.isFailure).toBe(false);
    expect(run?.result).toEqual({
      started: true,
      status: "started",
      message: "Started install_iphone.",
    });
    expect(seenActions).toEqual(["install_iphone"]);
  }).pipe(
    Effect.provide(
      makeLayer({
        runImpl: ({ action }) => {
          seenActions.push(action);
          return Effect.succeed({
            started: true,
            status: "started" as const,
            message: `Started ${action}.`,
          });
        },
      }),
    ),
  );
});

it.effect(
  "denies non-full-access callers on t3_fork_device_update_run and maps service errors",
  () =>
    Effect.gen(function* () {
      let called = false;
      yield* Effect.gen(function* () {
        const toolkit = yield* ForkUpdatesToolkit;
        const denied = (yield* toolkit
          .handle("t3_fork_device_update_run", { action: "check" })
          .pipe(Stream.unwrap, Stream.runCollect)).at(-1);
        expect(denied?.isFailure).toBe(true);
        expect(denied?.result).toMatchObject({ code: "capability_denied" });
        expect(called).toBe(false);
      }).pipe(
        Effect.provide(
          makeLayer({
            runtimeMode: "approval-required",
            runImpl: () => {
              called = true;
              return Effect.succeed({ started: true, status: "started" as const, message: "ok" });
            },
          }),
        ),
      );

      yield* Effect.gen(function* () {
        const toolkit = yield* ForkUpdatesToolkit;
        const unsupported = (yield* toolkit
          .handle("t3_fork_device_update_run", { action: "check" })
          .pipe(Stream.unwrap, Stream.runCollect)).at(-1);
        expect(unsupported?.isFailure).toBe(true);
        expect(unsupported?.result).toMatchObject({
          code: "capability_denied",
          message: expect.stringContaining("macOS"),
        });
      }).pipe(
        Effect.provide(
          makeLayer({
            runImpl: () => Effect.fail(new ForkDeviceUpdateError({ reason: "unsupported" })),
          }),
        ),
      );
    }),
);
