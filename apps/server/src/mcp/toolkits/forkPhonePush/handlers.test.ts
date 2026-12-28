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
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ForkPhonePushHandlers from "./handlers.ts";
import { ForkPhonePushToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:fork-phone-push");
const threadId = ThreadId.make("thread:fork-phone-push");
const projectId = ProjectId.make("project:fork-phone-push");
const runId = RunId.make("run:fork-phone-push");

const makeLayer = (options?: { readonly runtimeMode?: "full-access" | "approval-required" }) => {
  const runtimeMode = options?.runtimeMode ?? "full-access";
  const seedState = Layer.effectDiscard(
    Effect.gen(function* () {
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      yield* projectStore.apply({
        sequence: 1,
        eventId: EventId.make("seed:project:fork-phone-push"),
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
          title: "Fork Phone Push",
          workspaceRoot: "/workspace/fork-phone-push",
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
          id: EventId.make("seed:thread:fork-phone-push"),
          type: "thread.created",
          threadId,
          occurredAt: DateTime.makeUnsafe(0),
          payload: idleThreadProjection(shell).thread,
        },
        {
          id: EventId.make("seed:run:fork-phone-push"),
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
            userMessageId: MessageId.make("msg:fork-phone-push:1"),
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
    prefix: "t3-mcp-fork-phone-push-",
    name: "mcp-fork-phone-push",
    environmentDescriptor: {
      environmentId,
      label: "Mac mini",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.1.19",
      capabilities: { repositoryIdentity: false },
    },
  });
  const layerSupport = seedState.pipe(Layer.provideMerge(layerBase));

  return McpToolAccess.HandlersLayer.layer(ForkPhonePushHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerSupport,
        Layer.succeed(HostProcess.Environment, { FORK_PUSH_DIR: "/nonexistent-fork-push-dir" }),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "provider:fork-phone-push",
          thread: {
            threadId,
            providerSessionId: "provider:fork-phone-push",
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

it.effect("reads, updates, and tests fork phone push settings for full-access callers", () =>
  Effect.gen(function* () {
    const toolkit = yield* ForkPhonePushToolkit;
    const initial = (yield* toolkit
      .handle("t3_fork_phone_push_read", {})
      .pipe(Stream.unwrap, Stream.runCollect)).at(-1);
    expect(initial?.isFailure).toBe(false);
    expect(initial?.result).toMatchObject({ enabled: false, events: "needed" });

    const updated = (yield* toolkit
      .handle("t3_fork_phone_push_update", {
        enabled: true,
        quietHoursEnabled: true,
        quietStartHour: 23,
        mutedProjectIds: [projectId],
      })
      .pipe(Stream.unwrap, Stream.runCollect)).at(-1);
    expect(updated?.isFailure).toBe(false);
    expect(updated?.result).toMatchObject({
      enabled: true,
      events: "needed",
      quietHoursEnabled: true,
      quietStartHour: 23,
      quietEndHour: 7,
      mutedProjectIds: [projectId],
    });

    const tested = (yield* toolkit
      .handle("t3_fork_phone_push_test", {})
      .pipe(Stream.unwrap, Stream.runCollect)).at(-1);
    expect(tested?.isFailure).toBe(false);
    expect(tested?.result).toMatchObject({
      delivered: false,
      channels: [],
    });
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("denies non-full-access callers on phone push update and test tools", () =>
  Effect.gen(function* () {
    const toolkit = yield* ForkPhonePushToolkit;
    const deniedUpdate = (yield* toolkit
      .handle("t3_fork_phone_push_update", { enabled: true })
      .pipe(Stream.unwrap, Stream.runCollect)).at(-1);
    expect(deniedUpdate?.isFailure).toBe(true);
    expect(deniedUpdate?.result).toMatchObject({ code: "capability_denied" });

    const deniedTest = (yield* toolkit
      .handle("t3_fork_phone_push_test", {})
      .pipe(Stream.unwrap, Stream.runCollect)).at(-1);
    expect(deniedTest?.isFailure).toBe(true);
    expect(deniedTest?.result).toMatchObject({ code: "capability_denied" });
  }).pipe(Effect.provide(makeLayer({ runtimeMode: "approval-required" }))),
);
