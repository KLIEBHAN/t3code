import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import * as ForkDeviceUpdates from "./forkDeviceUpdates.ts";

const makeFixture = Effect.fn("ForkDeviceUpdates.testFixture")(function* (options?: {
  readonly buildHost?: string;
  readonly stagedMac?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-updates-" });
  const stateDir = path.join(root, "state");
  const repoDir = path.join(root, "repo");
  yield* fs.makeDirectory(path.join(repoDir, "scripts", "fork"), { recursive: true });
  yield* fs.makeDirectory(path.join(repoDir, ".git"), { recursive: true });
  yield* fs.makeDirectory(stateDir, { recursive: true });
  yield* fs.writeFileString(
    path.join(repoDir, "scripts", "fork", "manual-update.sh"),
    "#!/bin/bash\n",
  );
  yield* fs.writeFileString(
    path.join(repoDir, "scripts", "fork", "update-ios.sh"),
    "#!/bin/bash\n",
  );
  if (options?.buildHost) {
    yield* fs.writeFileString(
      path.join(repoDir, ".git", "config"),
      `[fork]\n\tbuildHost = ${options.buildHost}\n`,
    );
  }
  const commitA = "a".repeat(40);
  const commitB = "b".repeat(40);
  yield* fs.writeFileString(
    path.join(stateDir, "device-updates.json"),
    JSON.stringify({
      reportedAt: "2026-12-28T18:00:00+00:00",
      mac: {
        installed: { commit: commitA, version: "0.1.19", pullRequests: [126] },
        staged:
          options?.stagedMac === false
            ? null
            : { commit: commitB, version: "0.1.19", pullRequests: [127, 126] },
      },
      iphone: {
        installed: {
          commit: commitA,
          version: "2.6.3",
          pullRequests: [126],
          profileExpiresAt: "2027-01-02T18:00:00+00:00",
        },
        staged: null,
      },
    }),
  );
  return { root, stateDir, repoDir };
});

function makeServiceLayer(
  fixture: { readonly root: string; readonly stateDir: string; readonly repoDir: string },
  runtime: ForkDeviceUpdates.ForkDeviceUpdateRuntime,
  platform: NodeJS.Platform = "darwin",
) {
  const hostLayer = Layer.mergeAll(
    Layer.succeed(HostProcess.Platform, platform),
    Layer.succeed(HostProcess.HomeDirectory, fixture.root),
    Layer.succeed(HostProcess.Environment, {
      FORK_STATE_DIR: fixture.stateDir,
      FORK_REPO_DIR: fixture.repoDir,
    }),
  );
  return Layer.effect(
    ForkDeviceUpdates.ForkDeviceUpdates,
    ForkDeviceUpdates.makeForkDeviceUpdates(runtime),
  ).pipe(Layer.provide(hostLayer), Layer.provide(NodeServices.layer));
}

describe("ForkDeviceUpdates", () => {
  it.effect("exposes available actions, tracks live progress, and settles into lastResult", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeFixture({ stagedMac: true });
      const spawns: Array<{
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly runId: string | undefined;
        readonly prefix: string | undefined;
      }> = [];
      let alive = true;
      const serviceLayer = makeServiceLayer(fixture, {
        spawnDetached: ({ command, args, env }) => {
          spawns.push({
            command,
            args,
            runId: env.MANUAL_RUN_ID,
            prefix: env.MANUAL_FILE_PREFIX,
          });
          return Effect.succeed(4242);
        },
        isPidAlive: (pid) => pid === 4242 && alive,
        readProcessStart: (pid) => (pid === 4242 && alive ? "Mon Dec 28 20:00:00 2026" : null),
      });

      yield* Effect.gen(function* () {
        const service = yield* ForkDeviceUpdates.ForkDeviceUpdates;
        const initial = yield* service.read;
        expect(initial?.iphone?.installed?.profileExpiresAt).toBe("2027-01-02T18:00:00+00:00");
        expect(initial?.control?.availableActions).toEqual([
          "check",
          "install_mac",
          "install_iphone",
        ]);

        const started = yield* service.run({ action: "check" });
        expect(started.started).toBe(true);
        expect(spawns).toHaveLength(1);
        expect(spawns[0]!.prefix).toBe("ui-manual");
        const runId = spawns[0]!.runId!;
        yield* fs.writeFileString(
          path.join(fixture.stateDir, `ui-manual-progress.${runId}`),
          "3|Baut die App (2–3 Minuten) …\n",
        );

        const running = yield* service.read;
        expect(running?.control?.activeAction).toBe("check");
        expect(running?.control?.activeDetail).toBe("Building or fetching Mac app…");

        const busy = yield* service.run({ action: "install_iphone" });
        expect(busy).toMatchObject({ started: false, status: "busy" });

        alive = false;
        yield* fs.writeFileString(
          path.join(fixture.stateDir, `ui-manual-result.${runId}`),
          "status=waiting version=0.1.19 current=0.1.19 runs=0 host=\n",
        );
        const settled = yield* service.read;
        expect(settled?.control?.activeAction).toBeNull();
        expect(settled?.control?.lastResult).toMatchObject({
          action: "check",
          status: "succeeded",
          summary: "Mac update is staged and ready to install.",
        });
        expect(yield* fs.exists(path.join(fixture.stateDir, `ui-manual-result.${runId}`))).toBe(
          false,
        );
      }).pipe(Effect.provide(serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "hides iPhone updates on fetch-only Macs and rejects install_mac when nothing is staged",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture({ buildHost: "mac-mini", stagedMac: false });
        const serviceLayer = makeServiceLayer(fixture, {
          spawnDetached: () => Effect.succeed(1234),
          isPidAlive: () => false,
        });

        yield* Effect.gen(function* () {
          const service = yield* ForkDeviceUpdates.ForkDeviceUpdates;
          const report = yield* service.read;
          expect(report?.control?.availableActions).toEqual(["check"]);

          const unavailable = yield* service.run({ action: "install_mac" });
          expect(unavailable).toMatchObject({ started: false, status: "unavailable" });
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "serializes concurrent update triggers, bounds iPhone runs with a timeout, and reports unreachable outcomes accurately",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* makeFixture({ stagedMac: true });
        let spawnCount = 0;
        let iosCommand = "";
        let iosResultPath = "";
        let alive = true;
        const serviceLayer = makeServiceLayer(fixture, {
          spawnDetached: ({ args }) => {
            spawnCount += 1;
            iosCommand = args[1] ?? "";
            iosResultPath = args[4] ?? "";
            return Effect.succeed(5151);
          },
          isPidAlive: (pid) => pid === 5151 && alive,
        });

        yield* Effect.gen(function* () {
          const service = yield* ForkDeviceUpdates.ForkDeviceUpdates;
          const [first, second] = yield* Effect.all(
            [service.run({ action: "install_iphone" }), service.run({ action: "install_iphone" })],
            { concurrency: "unbounded" },
          );
          expect(spawnCount).toBe(1);
          expect(iosCommand).toContain("fork_run_with_timeout 3600");
          expect([first.status, second.status].toSorted()).toEqual(["busy", "started"]);

          alive = false;
          yield* fs.writeFileString(iosResultPath, "status=waiting\n");
          const settled = yield* service.read;
          expect(settled?.control?.lastResult).toMatchObject({
            action: "install_iphone",
            status: "failed",
            summary: "iPhone update is staged, but the iPhone was unreachable.",
          });
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("treats a reused PID with a different start time as exited instead of busy", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({ stagedMac: true });
      let processStart = "Mon Dec 28 20:00:00 2026";
      const serviceLayer = makeServiceLayer(fixture, {
        spawnDetached: () => Effect.succeed(6161),
        isPidAlive: (pid) => pid === 6161,
        readProcessStart: (pid) => (pid === 6161 ? processStart : null),
      });

      yield* Effect.gen(function* () {
        const service = yield* ForkDeviceUpdates.ForkDeviceUpdates;
        expect((yield* service.run({ action: "check" })).started).toBe(true);
        expect((yield* service.read)?.control?.activeAction).toBe("check");

        processStart = "Mon Dec 28 20:15:00 2026";
        const afterReuse = yield* service.read;
        expect(afterReuse?.control?.activeAction).toBeNull();
        expect(afterReuse?.control?.lastResult?.status).toBe("failed");
      }).pipe(Effect.provide(serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "terminates the spawned process group if persisting the action record fails and retains result files when saving completion fails",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeFixture({ stagedMac: true });
        const terminated: number[] = [];
        let iosResultPath = "";
        let alive = true;
        const hostLayer = Layer.mergeAll(
          Layer.succeed(HostProcess.Platform, "darwin"),
          Layer.succeed(HostProcess.HomeDirectory, fixture.root),
          Layer.succeed(HostProcess.Environment, {
            FORK_STATE_DIR: fixture.stateDir,
            FORK_REPO_DIR: fixture.repoDir,
          }),
        );
        let failActionWrites = true;
        const flakyFsLayer = Layer.succeed(FileSystem.FileSystem, {
          ...fs,
          rename: (oldPath, newPath) =>
            failActionWrites && newPath.endsWith("ui-update-action.json")
              ? Effect.fail(new Error("simulated rename failure") as never)
              : fs.rename(oldPath, newPath),
        });
        const serviceLayer = Layer.effect(
          ForkDeviceUpdates.ForkDeviceUpdates,
          ForkDeviceUpdates.makeForkDeviceUpdates({
            spawnDetached: ({ args }) => {
              iosResultPath = args[4] ?? "";
              return Effect.succeed(7171);
            },
            isPidAlive: (pid) => pid === 7171 && alive,
            terminateProcessGroup: (pid) => {
              terminated.push(pid);
            },
          }),
        ).pipe(
          Layer.provide(Layer.mergeAll(hostLayer, flakyFsLayer, Path.layer)),
          Layer.provide(NodeServices.layer),
        );

        yield* Effect.gen(function* () {
          const service = yield* ForkDeviceUpdates.ForkDeviceUpdates;
          const failedStart = yield* Effect.flip(service.run({ action: "install_iphone" }));
          expect(failedStart.reason).toBe("spawn_failed");
          expect(terminated).toEqual([7171]);

          failActionWrites = false;
          expect((yield* service.run({ action: "install_iphone" })).started).toBe(true);
          alive = false;
          yield* fs.writeFileString(iosResultPath, "status=timeout\n");

          failActionWrites = true;
          const firstRead = yield* service.read;
          expect(firstRead?.control?.lastResult).toMatchObject({
            action: "install_iphone",
            status: "failed",
            summary: "iPhone update timed out. Check update-ios-ui.log on this Mac.",
          });
          expect(yield* fs.exists(iosResultPath)).toBe(true);

          failActionWrites = false;
          const retryRead = yield* service.read;
          expect(retryRead?.control?.lastResult).toMatchObject({
            action: "install_iphone",
            status: "failed",
            summary: "iPhone update timed out. Check update-ios-ui.log on this Mac.",
          });
          expect(yield* fs.exists(iosResultPath)).toBe(false);
          expect(yield* fs.exists(path.join(fixture.stateDir, "ui-update-action.json"))).toBe(true);
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("catches asynchronous spawn errors without crashing the server", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({ stagedMac: true });
      const err = yield* Effect.flip(
        ForkDeviceUpdates.defaultRuntime.spawnDetached({
          command: "/nonexistent-t3-fork-updater-binary",
          args: [],
          cwd: fixture.repoDir,
          env: {},
        }),
      );
      expect(err.reason).toBe("spawn_failed");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "completes action persistence even when the requesting fiber is interrupted mid-spawn",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture({ stagedMac: true });
        const enteredSpawn = yield* Deferred.make<void>();
        const releaseSpawn = yield* Deferred.make<void>();
        const serviceLayer = makeServiceLayer(fixture, {
          spawnDetached: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(enteredSpawn, undefined);
              yield* Deferred.await(releaseSpawn);
              return 8181;
            }),
          isPidAlive: (pid) => pid === 8181,
        });

        yield* Effect.gen(function* () {
          const service = yield* ForkDeviceUpdates.ForkDeviceUpdates;
          const fiber = yield* Effect.forkChild(service.run({ action: "check" }));
          yield* Deferred.await(enteredSpawn);
          const interruptFiber = yield* Effect.forkChild(Fiber.interrupt(fiber));
          yield* Effect.yieldNow;
          yield* Deferred.succeed(releaseSpawn, undefined);
          yield* Fiber.await(interruptFiber);

          const after = yield* service.read;
          expect(after?.control?.activeAction).toBe("check");
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
