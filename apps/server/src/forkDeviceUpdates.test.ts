import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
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
      }> = [];
      let alive = true;
      const serviceLayer = makeServiceLayer(fixture, {
        spawnDetached: ({ command, args, env }) => {
          spawns.push({ command, args, runId: env.MANUAL_RUN_ID });
          return 4242;
        },
        isPidAlive: (pid) => pid === 4242 && alive,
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
        const runId = spawns[0]!.runId!;
        yield* fs.writeFileString(
          path.join(fixture.stateDir, `manual-progress.${runId}`),
          "3|Baut die App (2–3 Minuten) …\n",
        );

        const running = yield* service.read;
        expect(running?.control?.activeAction).toBe("check");
        expect(running?.control?.activeDetail).toBe("Building or fetching Mac app…");

        const busy = yield* service.run({ action: "install_iphone" });
        expect(busy).toMatchObject({ started: false, status: "busy" });

        alive = false;
        yield* fs.writeFileString(
          path.join(fixture.stateDir, `manual-result.${runId}`),
          "status=waiting version=0.1.19 current=0.1.19 runs=0 host=\n",
        );
        const settled = yield* service.read;
        expect(settled?.control?.activeAction).toBeNull();
        expect(settled?.control?.lastResult).toMatchObject({
          action: "check",
          status: "succeeded",
          summary: "Mac update is staged and ready to install.",
        });
        expect(yield* fs.exists(path.join(fixture.stateDir, `manual-result.${runId}`))).toBe(false);
      }).pipe(Effect.provide(serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "hides iPhone updates on fetch-only Macs and rejects install_mac when nothing is staged",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture({ buildHost: "mac-mini", stagedMac: false });
        const serviceLayer = makeServiceLayer(fixture, {
          spawnDetached: () => 1234,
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
    "serializes concurrent update triggers and reports unreachable iPhone outcomes accurately",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* makeFixture({ stagedMac: true });
        let spawnCount = 0;
        let iosResultPath = "";
        let alive = true;
        const serviceLayer = makeServiceLayer(fixture, {
          spawnDetached: ({ args }) => {
            spawnCount += 1;
            iosResultPath = args[4] ?? "";
            return 5151;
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
});
