import type { MilestoneEvent } from "@t3tools/contracts/milestones";
import type { ForkPhonePushTestResult } from "@t3tools/contracts/server";
import { resolveForkPhonePushSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";
import {
  type PendingPhonePush,
  classifyMilestoneForPush,
  formatPhonePushBatch,
  isWithinQuietHours,
} from "./policy.ts";
import { type ForkPhonePushMessage, sendForkPhonePush, shortHostLabel } from "./sender.ts";

export interface ForkPhonePushOptions {
  readonly send?: (payload: ForkPhonePushMessage) => Effect.Effect<ForkPhonePushTestResult>;
  readonly urgentCoalesceMs?: number;
  readonly normalCoalesceMs?: number;
  readonly localHour?: () => Effect.Effect<number>;
}

const LOG_FILE = "fork-phone-push.ndjson";
const DEFAULT_URGENT_COALESCE_MS = 1_500;
const DEFAULT_NORMAL_COALESCE_MS = 4_000;

export class ForkPhonePush extends Context.Service<
  ForkPhonePush,
  {
    /** Flushes any coalesced pushes waiting in memory immediately. */
    readonly flush: Effect.Effect<void>;
  }
>()("t3/forkPhonePush/ForkPhonePush") {}

interface BufferState {
  readonly items: ReadonlyArray<PendingPhonePush>;
  readonly hasUrgent: boolean;
  readonly flushFiber: Fiber.Fiber<void, never> | null;
}

const EMPTY_BUFFER: BufferState = {
  items: [],
  hasUrgent: false,
  flushFiber: null,
};

const encodeJsonLine = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const defaultLocalHour = () =>
  DateTime.now.pipe(
    Effect.map((now) => DateTime.toParts(DateTime.setZone(now, DateTime.zoneMakeLocal())).hour),
  );

export const makeForkPhonePush = Effect.fn("ForkPhonePush.make")(function* (
  options?: ForkPhonePushOptions,
) {
  const hub = yield* MilestoneHub.MilestoneHub;
  const background = yield* BackgroundPolicy.BackgroundPolicy;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* Settings.ServerSettingsService;
  const { logsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const hostname = yield* HostProcess.Hostname;
  const hostLabel = shortHostLabel(hostname);

  const urgentCoalesceMs = options?.urgentCoalesceMs ?? DEFAULT_URGENT_COALESCE_MS;
  const normalCoalesceMs = options?.normalCoalesceMs ?? DEFAULT_NORMAL_COALESCE_MS;
  const getLocalHour = options?.localHour ?? defaultLocalHour;
  const deliver =
    options?.send ??
    ((payload: ForkPhonePushMessage) =>
      sendForkPhonePush(payload).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcess.Environment, env),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ));

  const bufferRef = yield* Ref.make<BufferState>(EMPTY_BUFFER);
  const bufferLock = yield* Semaphore.make(1);

  const appendLog = Effect.fnUntraced(
    function* (entry: Record<string, unknown>) {
      const file = path.join(logsDir, LOG_FILE);
      const line = yield* encodeJsonLine(entry);
      yield* fs.makeDirectory(logsDir, { recursive: true });
      yield* fs.writeFileString(file, `${line}\n`, { flag: "a" });
    },
    (effect) => Effect.ignore(effect),
  );

  const flushEffect = Effect.fn("ForkPhonePush.flush")(function* () {
    const drained = yield* bufferLock.withPermits(1)(
      Ref.modify(bufferRef, (state) => [
        state.items,
        { items: [], hasUrgent: false, flushFiber: null },
      ]),
    );
    if (drained.length === 0) return;
    // Re-check policy at delivery time in case settings, focus, or quiet hours changed during coalescing.
    const [rawSettings, localHour] = yield* Effect.all([
      serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined)),
      getLocalHour(),
    ]);
    const settings = resolveForkPhonePushSettings(rawSettings);
    if (!settings.enabled) return;
    if (settings.skipWhenActive) {
      const bgSnapshot = yield* background.snapshot.pipe(Effect.orElseSucceed(() => null));
      if ((bgSnapshot?.activeForegroundLeaseCount ?? 0) > 0) return;
    }
    const inQuietHours =
      settings.quietHoursEnabled &&
      isWithinQuietHours(localHour, settings.quietStartHour, settings.quietEndHour);
    const deliverable = drained.filter((item) => {
      if (item.projectId !== null && settings.mutedProjectIds.includes(item.projectId)) {
        return false;
      }
      if (!item.urgent && settings.events !== "all") {
        return false;
      }
      if (inQuietHours && !(settings.allowUrgentDuringQuiet && item.urgent)) {
        return false;
      }
      return true;
    });
    const formatted = formatPhonePushBatch(hostLabel, deliverable);
    if (formatted === null) return;
    const result = yield* deliver({
      barkEvent: formatted.barkEvent,
      ntfyPriority: formatted.ntfyPriority,
      title: formatted.title,
      message: formatted.message,
    });
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* appendLog({
      at,
      delivered: result.delivered,
      channels: result.channels,
      count: formatted.count,
      categories: formatted.categories,
    });
  });

  const flush = Effect.suspend(() => flushEffect());

  const scheduleFlush = Effect.fnUntraced(function* (delayMs: number) {
    const fiber = yield* Effect.sleep(Duration.millis(delayMs)).pipe(
      Effect.andThen(flush),
      Effect.forkScoped,
    );
    return fiber;
  });

  const enqueue = Effect.fnUntraced(function* (item: PendingPhonePush) {
    yield* bufferLock.withPermits(1)(
      Effect.gen(function* () {
        const previous = yield* Ref.get(bufferRef);
        const shouldEscalate = item.urgent && !previous.hasUrgent && previous.flushFiber !== null;
        if (shouldEscalate && previous.flushFiber !== null) {
          yield* Fiber.interrupt(previous.flushFiber);
        }
        const needsTimer = previous.flushFiber === null || shouldEscalate;
        const nextFiber = needsTimer
          ? yield* scheduleFlush(item.urgent ? urgentCoalesceMs : normalCoalesceMs)
          : previous.flushFiber;
        yield* Ref.update(bufferRef, (state) => ({
          items: [...state.items, item],
          hasUrgent: state.hasUrgent || item.urgent,
          flushFiber: nextFiber,
        }));
      }),
    );
  });

  // Runs per milestone event; returns before DB lookups when phone push is off.
  const handleMilestone = Effect.fnUntraced(
    function* (event: MilestoneEvent) {
      const rawSettings = yield* serverSettings.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      const settings = resolveForkPhonePushSettings(rawSettings);
      if (!settings.enabled || event.isSubagentChild) return;

      const [bgSnapshot, localHour, now] = yield* Effect.all([
        background.snapshot.pipe(Effect.orElseSucceed(() => null)),
        getLocalHour(),
        DateTime.now,
      ]);
      const activeForegroundLeaseCount = bgSnapshot?.activeForegroundLeaseCount ?? 0;

      const thread =
        event.threadId === null
          ? null
          : yield* projections.getThreadShell(event.threadId).pipe(
              Effect.map((found) =>
                found === null
                  ? null
                  : {
                      title: found.title,
                      snoozed:
                        found.snoozedUntil != null &&
                        DateTime.isGreaterThan(found.snoozedUntil, now),
                      settled: found.settledOverride === "settled",
                      heldByBackgroundMonitor: monitorHoldsWakeCompletion(found),
                    },
              ),
              Effect.orElseSucceed(() => null),
            );

      const projectTitle =
        event.projectId === null
          ? null
          : yield* projects.getShell(event.projectId).pipe(
              Effect.map((found) =>
                Option.match(found, { onNone: () => null, onSome: (p) => p.title }),
              ),
              Effect.orElseSucceed(() => null),
            );

      const pending = classifyMilestoneForPush({
        event,
        settings,
        localHour,
        activeForegroundLeaseCount,
        thread,
        projectTitle,
      });
      if (pending !== null) {
        yield* enqueue(pending);
      }
    },
    (effect) => Effect.ignore(effect),
  );

  const stream = yield* hub.subscribe();
  yield* forkParked(stream.pipe(Stream.runForEach((event) => handleMilestone(event))));

  return ForkPhonePush.of({ flush });
});

export const layer = Layer.effect(ForkPhonePush, makeForkPhonePush());
