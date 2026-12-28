import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProjectId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MilestoneId, type MilestoneEvent } from "@t3tools/contracts/milestones";
import { DEFAULT_SERVER_SETTINGS, resolveForkPhonePushSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";
import * as ForkPhonePush from "./ForkPhonePush.ts";
import {
  classifyMilestoneForPush,
  formatPhonePushBatch,
  isWithinQuietHours,
  type ThreadPushContext,
} from "./policy.ts";
import type { ForkPhonePushMessage } from "./sender.ts";

const projectA = ProjectId.make("proj-a");
const projectB = ProjectId.make("proj-b");
const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");

const baseThread: ThreadPushContext = {
  title: "Fix PR watch",
  snoozed: false,
  settled: false,
  heldByBackgroundMonitor: false,
};

function makeNeedsInputEvent(
  kind: "approval" | "user_input",
  overrides?: Partial<Extract<MilestoneEvent, { type: "thread.needs_input" }>>,
): MilestoneEvent {
  return {
    id: MilestoneId.make(`thread.needs_input:${kind}:${overrides?.threadId ?? threadA}`),
    occurredAt: "2026-12-28T18:00:00.000Z",
    projectId: projectA,
    threadId: threadA,
    parentThreadId: null,
    actor: { type: "agent" },
    isSubagentChild: false,
    type: "thread.needs_input",
    requestId: RuntimeRequestId.make("req-1"),
    kind,
    ...overrides,
  };
}

function makeRunSettledEvent(
  outcome: "completed" | "failed",
  overrides?: Partial<Extract<MilestoneEvent, { type: "thread.run_settled" }>>,
): MilestoneEvent {
  return {
    id: MilestoneId.make(`thread.run_settled:${outcome}:${overrides?.threadId ?? threadA}`),
    occurredAt: "2026-12-28T18:00:00.000Z",
    projectId: projectA,
    threadId: threadA,
    parentThreadId: null,
    actor: { type: "agent" },
    isSubagentChild: false,
    type: "thread.run_settled",
    runId: RunId.make("run-1"),
    outcome,
    ...overrides,
  };
}

describe("forkPhonePush policy", () => {
  it("handles overnight and daytime quiet hour windows", () => {
    expect(isWithinQuietHours(23, 22, 7)).toBe(true);
    expect(isWithinQuietHours(6, 22, 7)).toBe(true);
    expect(isWithinQuietHours(7, 22, 7)).toBe(false);
    expect(isWithinQuietHours(21, 22, 7)).toBe(false);
    expect(isWithinQuietHours(13, 13, 15)).toBe(true);
    expect(isWithinQuietHours(15, 13, 15)).toBe(false);
    expect(isWithinQuietHours(10, 10, 10)).toBe(false);
  });

  it("filters by event mode, quiet hours, foreground activity, muted projects, and PR monitors", () => {
    const enabled = resolveForkPhonePushSettings({
      forkPhonePush: {
        enabled: true,
        events: "needed",
        skipWhenActive: true,
        quietHoursEnabled: true,
        quietStartHour: 22,
        quietEndHour: 7,
        allowUrgentDuringQuiet: false,
        mutedProjectIds: [projectB],
      },
    });

    // Approval pushes during daytime when inactive.
    expect(
      classifyMilestoneForPush({
        event: makeNeedsInputEvent("approval"),
        settings: enabled,
        localHour: 14,
        activeForegroundLeaseCount: 0,
        thread: baseThread,
        projectTitle: "t3code",
      }),
    ).toMatchObject({ barkEvent: "rueckfrage", ntfyPriority: 4, category: "approval" });

    // Suppressed when user is active in app.
    expect(
      classifyMilestoneForPush({
        event: makeNeedsInputEvent("approval"),
        settings: enabled,
        localHour: 14,
        activeForegroundLeaseCount: 1,
        thread: baseThread,
        projectTitle: "t3code",
      }),
    ).toBeNull();

    // Suppressed for muted projects.
    expect(
      classifyMilestoneForPush({
        event: makeNeedsInputEvent("approval", { projectId: projectB }),
        settings: enabled,
        localHour: 14,
        activeForegroundLeaseCount: 0,
        thread: baseThread,
        projectTitle: "noisy",
      }),
    ).toBeNull();

    // Quiet hours blocks approvals unless allowUrgentDuringQuiet is enabled.
    expect(
      classifyMilestoneForPush({
        event: makeNeedsInputEvent("approval"),
        settings: enabled,
        localHour: 23,
        activeForegroundLeaseCount: 0,
        thread: baseThread,
        projectTitle: "t3code",
      }),
    ).toBeNull();
    expect(
      classifyMilestoneForPush({
        event: makeNeedsInputEvent("approval"),
        settings: { ...enabled, allowUrgentDuringQuiet: true },
        localHour: 23,
        activeForegroundLeaseCount: 0,
        thread: baseThread,
        projectTitle: "t3code",
      }),
    ).not.toBeNull();

    // Completed threads wait for events="all" and stay silent while held by a PR watch monitor.
    expect(
      classifyMilestoneForPush({
        event: makeRunSettledEvent("completed"),
        settings: enabled,
        localHour: 14,
        activeForegroundLeaseCount: 0,
        thread: baseThread,
        projectTitle: "t3code",
      }),
    ).toBeNull();
    expect(
      classifyMilestoneForPush({
        event: makeRunSettledEvent("completed"),
        settings: { ...enabled, events: "all" },
        localHour: 14,
        activeForegroundLeaseCount: 0,
        thread: { ...baseThread, heldByBackgroundMonitor: true },
        projectTitle: "t3code",
      }),
    ).toBeNull();
    expect(
      classifyMilestoneForPush({
        event: makeRunSettledEvent("completed"),
        settings: { ...enabled, events: "all" },
        localHour: 14,
        activeForegroundLeaseCount: 0,
        thread: baseThread,
        projectTitle: "t3code",
      }),
    ).toMatchObject({ barkEvent: "fertig", ntfyPriority: 3, category: "completed" });
  });

  it("coalesces burst items with highest severity and deduplicates repeated keys", () => {
    const allSettings = resolveForkPhonePushSettings({
      forkPhonePush: { enabled: true, events: "all", skipWhenActive: false },
    });
    const first = classifyMilestoneForPush({
      event: makeRunSettledEvent("completed", { threadId: threadA }),
      settings: allSettings,
      localHour: 14,
      activeForegroundLeaseCount: 0,
      thread: baseThread,
      projectTitle: "t3code",
    })!;
    const second = classifyMilestoneForPush({
      event: makeRunSettledEvent("failed", { threadId: threadB }),
      settings: allSettings,
      localHour: 14,
      activeForegroundLeaseCount: 0,
      thread: { ...baseThread, title: "Deploy check" },
      projectTitle: "tatex",
    })!;

    const single = formatPhonePushBatch("mac-mini", [first]);
    expect(single?.message).toBe("mac-mini: Finished (t3code) · Fix PR watch");

    const burst = formatPhonePushBatch("mac-mini", [first, first, second]);
    expect(burst).toMatchObject({
      barkEvent: "fehler",
      ntfyPriority: 4,
      count: 2,
      message: "mac-mini: 1 finished, 1 failure · t3code, tatex",
    });
  });
});

describe("ForkPhonePush service", () => {
  it.effect("subscribes to MilestoneHub, coalesces bursts, and logs deliveries", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-push-" });
      const logsDir = path.join(root, "logs");
      const sent: ForkPhonePushMessage[] = [];

      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        forkPhonePush: {
          enabled: true,
          events: "all" as const,
          skipWhenActive: true,
          quietHoursEnabled: false,
          quietStartHour: 22,
          quietEndHour: 7,
          allowUrgentDuringQuiet: false,
          mutedProjectIds: [],
        },
      };

      const depsLayer = Layer.mergeAll(
        MilestoneHub.layer,
        Layer.succeed(ServerActivation.ServerActivation, Effect.void),
        Layer.succeed(ServerConfig.ServerConfig, {
          logsDir,
        } as unknown as ServerConfig.ServerConfig["Service"]),
        Layer.succeed(Settings.ServerSettingsService, {
          getSettings: Effect.succeed(settings),
          subscribeChanges: Effect.succeed(Stream.empty),
        } as unknown as Settings.ServerSettingsService["Service"]),
        Layer.succeed(BackgroundPolicy.BackgroundPolicy, {
          snapshot: Effect.succeed({
            hostPower: {
              onBattery: "false",
              lowPowerMode: "false",
              locked: "false",
              suspended: false,
              thermalState: "nominal",
              stale: false,
              updatedAt: DateTime.makeUnsafe(0),
            },
            leases: [],
            activeForegroundLeaseCount: 0,
            activeScopeKeys: [],
            shouldRunOpportunisticWork: false,
            updatedAt: DateTime.makeUnsafe(0),
          }),
        } as unknown as BackgroundPolicy.BackgroundPolicy["Service"]),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: () =>
            Effect.succeed({
              title: "Release build",
              snoozedUntil: null,
              settledOverride: null,
              pendingBackgroundTasks: [],
            }),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
        Layer.succeed(ProjectStore.ProjectStoreV2, {
          getShell: () => Effect.succeedSome({ title: "t3code" }),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Layer.succeed(HostProcess.Hostname, "mac-mini.local"),
        Layer.succeed(HostProcess.HomeDirectory, root),
        Layer.succeed(HostProcess.Environment, {}),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, {
          exitCode: () => Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        } as unknown as ChildProcessSpawner.ChildProcessSpawner["Service"]),
      );

      const serviceLayer = Layer.effect(
        ForkPhonePush.ForkPhonePush,
        ForkPhonePush.makeForkPhonePush({
          urgentCoalesceMs: 10,
          normalCoalesceMs: 25,
          localHour: () => Effect.succeed(15),
          send: (payload) =>
            Effect.sync(() => {
              sent.push(payload);
              return { delivered: true, channels: ["bark", "ntfy"], message: "Sent." };
            }),
        }),
      ).pipe(Layer.provideMerge(depsLayer), Layer.provide(NodeServices.layer));

      yield* Effect.gen(function* () {
        const hub = yield* MilestoneHub.MilestoneHub;
        const push = yield* ForkPhonePush.ForkPhonePush;
        yield* hub.publish(makeNeedsInputEvent("user_input"));
        // Drain the subscriber fiber before forcing flush.
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* push.flush;

        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({
          barkEvent: "rueckfrage",
          ntfyPriority: 4,
          message: "mac-mini: Question waiting (t3code) · Release build",
        });

        const log = yield* fs.readFileString(path.join(logsDir, "fork-phone-push.ndjson"));
        expect(JSON.parse(log.trim())).toMatchObject({
          delivered: true,
          channels: ["bark", "ntfy"],
          count: 1,
          categories: ["question"],
        });
      }).pipe(Effect.provide(serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "suppresses a buffered batch if phone push is disabled or quiet hours start before flush",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-push-cancel-" });
        const sent: ForkPhonePushMessage[] = [];
        let enabled = true;
        let hour = 21;

        const depsLayer = Layer.mergeAll(
          MilestoneHub.layer,
          Layer.succeed(ServerActivation.ServerActivation, Effect.void),
          Layer.succeed(ServerConfig.ServerConfig, {
            logsDir: root,
          } as unknown as ServerConfig.ServerConfig["Service"]),
          Layer.succeed(Settings.ServerSettingsService, {
            getSettings: Effect.sync(() => ({
              ...DEFAULT_SERVER_SETTINGS,
              forkPhonePush: {
                enabled,
                events: "all" as const,
                skipWhenActive: false,
                quietHoursEnabled: true,
                quietStartHour: 22,
                quietEndHour: 7,
                allowUrgentDuringQuiet: false,
              },
            })),
            subscribeChanges: Effect.succeed(Stream.empty),
          } as unknown as Settings.ServerSettingsService["Service"]),
          Layer.succeed(BackgroundPolicy.BackgroundPolicy, {
            snapshot: Effect.succeed({
              hostPower: {
                onBattery: "false",
                lowPowerMode: "false",
                locked: "false",
                suspended: false,
                thermalState: "nominal",
                stale: false,
                updatedAt: DateTime.makeUnsafe(0),
              },
              leases: [],
              activeForegroundLeaseCount: 0,
              activeScopeKeys: [],
              shouldRunOpportunisticWork: false,
              updatedAt: DateTime.makeUnsafe(0),
            }),
          } as unknown as BackgroundPolicy.BackgroundPolicy["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: () =>
              Effect.succeed({
                title: "Release build",
                snoozedUntil: null,
                settledOverride: null,
                pendingBackgroundTasks: [],
              }),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(ProjectStore.ProjectStoreV2, {
            getShell: () => Effect.succeedSome({ title: "t3code" }),
          } as unknown as ProjectStore.ProjectStoreV2["Service"]),
          Layer.succeed(HostProcess.Hostname, "mac-mini.local"),
          Layer.succeed(HostProcess.HomeDirectory, root),
          Layer.succeed(HostProcess.Environment, {}),
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, {
            exitCode: () => Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          } as unknown as ChildProcessSpawner.ChildProcessSpawner["Service"]),
        );

        const serviceLayer = Layer.effect(
          ForkPhonePush.ForkPhonePush,
          ForkPhonePush.makeForkPhonePush({
            urgentCoalesceMs: 100,
            normalCoalesceMs: 250,
            localHour: () => Effect.sync(() => hour),
            send: (payload) =>
              Effect.sync(() => {
                sent.push(payload);
                return { delivered: true, channels: ["bark"], message: "Sent." };
              }),
          }),
        ).pipe(Layer.provideMerge(depsLayer), Layer.provide(NodeServices.layer));

        yield* Effect.gen(function* () {
          const hub = yield* MilestoneHub.MilestoneHub;
          const push = yield* ForkPhonePush.ForkPhonePush;
          yield* hub.publish(makeNeedsInputEvent("approval"));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          hour = 22;
          yield* push.flush;
          expect(sent).toHaveLength(0);

          hour = 21;
          yield* hub.publish(makeNeedsInputEvent("approval"));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          enabled = false;
          yield* push.flush;
          expect(sent).toHaveLength(0);
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
