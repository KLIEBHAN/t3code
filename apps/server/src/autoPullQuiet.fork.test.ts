import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { VcsProcessSpawnError } from "@t3tools/contracts/vcs";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { makeQuietRoots } from "./autoPullQuiet.fork.ts";
import * as ServerConfig from "./config.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";

const layerNoGit = Layer.succeed(
  VcsProcess.VcsProcess,
  VcsProcess.VcsProcess.of({
    run: ({ operation, command, cwd }) =>
      Effect.fail(
        new VcsProcessSpawnError({
          operation,
          command,
          cwd,
          cause: new Error("no Git in this test"),
        }),
      ),
  }),
);
const layerRealPath = FileSystem.layerNoop({ realPath: Effect.succeed });

const layerRegistry = Layer.effect(
  VcsDriverRegistry.VcsDriverRegistry,
  Effect.map(GitVcsDriver.makeVcsDriver, (driver) => {
    const handle = (cwd: string): VcsDriverRegistry.VcsDriverHandle => ({
      kind: "git",
      repository: {
        kind: "git",
        rootPath: TrimmedNonEmptyString.make(cwd),
        metadataPath: null,
        freshness: {
          observedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
          source: "live-local",
          expiresAt: Option.none(),
        },
      },
      driver,
    });
    return VcsDriverRegistry.VcsDriverRegistry.of({
      get: () => Effect.succeed(driver),
      detect: ({ cwd }) => Effect.succeed(handle(cwd)),
      resolve: ({ cwd }) => Effect.succeed(handle(cwd)),
    });
  }),
).pipe(Layer.provide([layerNoGit, layerRealPath, Path.layer, NodeCrypto.layer]));

it.effect("automatic pull asks a root whose remote does not move less and less often", () =>
  Effect.gen(function* () {
    const behind = new Map([
      ["/quiet", 0],
      ["/busy", 0],
    ]);
    const asked: Array<string> = [];
    const pulled: Array<string> = [];
    const facts = (cwd: string) => ({
      isRepo: true,
      isDefaultBranch: true,
      branch: "main",
      upstreamRef: "origin/main",
      hasUpstream: true,
      aheadCount: 0,
      behindCount: behind.get(cwd) ?? 0,
      aheadOfDefaultCount: 0,
    });
    const layerGit = Layer.effect(
      GitVcsDriver.GitVcsDriver,
      Effect.map(GitVcsDriver.GitVcsDriver, (base) =>
        GitVcsDriver.GitVcsDriver.of({
          ...base,
          statusDetailsRemote: (cwd) =>
            Effect.sync(() => {
              asked.push(cwd);
              return { ...facts(cwd), hasPrimaryRemote: true, defaultBranch: "main" };
            }),
          statusDetailsLocal: (cwd) =>
            Effect.sync(() => ({
              ...facts(cwd),
              hasOriginRemote: true,
              hasWorkingTreeChanges: false,
              workingTree: { files: [], insertions: 0, deletions: 0 },
            })),
          pullCurrentBranch: (cwd) =>
            Effect.sync(() => {
              pulled.push(cwd);
              behind.set(cwd, 0);
              return { status: "pulled", refName: "main", upstreamRef: "origin/main" };
            }),
        }),
      ),
    ).pipe(
      Layer.provide(GitVcsDriver.layer),
      Layer.provide(layerNoGit),
      Layer.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "auto-pull-quiet-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    );
    const layerWorkflow = GitWorkflowService.layerGitOnly.pipe(
      Layer.provide([layerGit, layerRegistry, layerRealPath]),
    );
    const pass = ServerRuntimeStartup.autoPullProjects(
      [...behind.keys()].map((workspaceRoot) => ({
        id: ProjectId.make(workspaceRoot),
        workspaceRoot,
      })),
      { ...DEFAULT_SERVER_SETTINGS, defaultAutoPull: true },
      { interval: Duration.seconds(30), roots: new Map(), quietDelayMs: makeQuietRoots() },
    );
    /** The minutes at which each root is asked while a pass runs every 30 seconds. */
    const minutesAsked = Effect.fnUntraced(function* (minutes: number, busy: boolean) {
      const quiet: Array<number> = [];
      const busyAt: Array<number> = [];
      for (let half = 0; half < minutes * 2; half += 1) {
        asked.length = 0;
        // One commit every minute.
        if (busy && half % 2 === 0) behind.set("/busy", 1);
        yield* pass;
        if (asked.includes("/quiet")) quiet.push(half / 2);
        if (asked.includes("/busy")) busyAt.push(half / 2);
        yield* TestClock.adjust("30 seconds");
      }
      return { quiet, busyAt };
    });

    yield* Effect.gen(function* () {
      const first = yield* minutesAsked(64, true);
      assert.deepEqual(first.quiet, [0, 0.5, 1, 2, 4, 8, 16, 31, 46, 61]);
      // Every pass that finds a commit pulls it, and the root never gets quiet.
      assert.lengthOf(first.busyAt, 128);
      assert.lengthOf(pulled, 64);

      // The first commit after a silence comes within 15 minutes. The pull at 12 starts over: 12.5
      // is the first pass to see the new state, and the waits grow again from 13 on.
      behind.set("/quiet", 1);
      pulled.length = 0;
      const second = yield* minutesAsked(16, false);
      assert.deepEqual(second.quiet, [12, 12.5, 13, 13.5, 14.5]);
      assert.deepEqual(pulled, ["/quiet"]);
    }).pipe(Effect.provide([layerGit, layerWorkflow]));
  }),
);
