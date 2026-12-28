// oxlint-disable-next-line effecttsgo/node-builtin-import -- detached updater must outlive the server process when restarting the Mac app
import * as NodeChildProcess from "node:child_process";
import * as NodeProcess from "node:process";
import {
  ForkDeviceUpdateAction,
  ForkDeviceUpdateControl,
  ForkDeviceUpdateError,
  ForkDeviceUpdateLastResult,
  type ForkDeviceUpdateRunInput,
  type ForkDeviceUpdateRunResult,
  ForkDeviceUpdates as ForkDeviceUpdatesSchema,
} from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const decodeReport = Schema.decodeUnknownEffect(Schema.fromJsonString(ForkDeviceUpdatesSchema));

const StoredUiAction = Schema.Struct({
  runId: Schema.String,
  action: ForkDeviceUpdateAction,
  pid: Schema.Int,
  startedAt: Schema.String,
  pidStart: Schema.optionalKey(Schema.String),
  finished: Schema.optionalKey(ForkDeviceUpdateLastResult),
});
type StoredUiAction = typeof StoredUiAction.Type;

const decodeStoredAction = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredUiAction));
const encodeStoredAction = Schema.encodeUnknownEffect(Schema.fromJsonString(StoredUiAction));

const UI_ACTION_FILE = "ui-update-action.json";

export interface ForkDeviceUpdateRuntime {
  readonly spawnDetached: (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd: string;
    readonly env: Readonly<Record<string, string | undefined>>;
  }) => Effect.Effect<number, ForkDeviceUpdateError>;
  readonly isPidAlive: (pid: number) => boolean;
  readonly readProcessStart?: (pid: number) => string | null;
  readonly terminateProcessGroup?: (pid: number) => void;
}

export const defaultRuntime: ForkDeviceUpdateRuntime = {
  spawnDetached: ({ command, args, cwd, env }) =>
    Effect.callback<number, ForkDeviceUpdateError>((resume) => {
      let child: NodeChildProcess.ChildProcess;
      try {
        child = NodeChildProcess.spawn(command, [...args], {
          cwd,
          env,
          detached: true,
          stdio: "ignore",
        });
      } catch (cause) {
        resume(Effect.fail(new ForkDeviceUpdateError({ reason: "spawn_failed", cause })));
        return;
      }
      let settled = false;
      const onError = (cause: Error) => {
        if (settled) return;
        settled = true;
        child.off("spawn", onSpawn);
        resume(Effect.fail(new ForkDeviceUpdateError({ reason: "spawn_failed", cause })));
      };
      const onSpawn = () => {
        if (settled) return;
        settled = true;
        child.off("error", onError);
        // Keep an error sink after unref so late child-process errors cannot crash the server.
        child.on("error", () => {});
        child.unref();
        if (typeof child.pid !== "number" || child.pid <= 0) {
          resume(
            Effect.fail(
              new ForkDeviceUpdateError({
                reason: "spawn_failed",
                cause: "spawn returned no pid",
              }),
            ),
          );
          return;
        }
        resume(Effect.succeed(child.pid));
      };
      child.once("error", onError);
      child.once("spawn", onSpawn);
      return Effect.sync(() => {
        if (settled) return;
        settled = true;
        child.off("error", onError);
        child.off("spawn", onSpawn);
        child.on("error", () => {});
        child.once("spawn", () => {
          child.unref();
          if (typeof child.pid === "number" && child.pid > 0) {
            defaultRuntime.terminateProcessGroup?.(child.pid);
          }
        });
      });
    }),
  isPidAlive: (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      NodeProcess.kill(pid, 0);
      return true;
    } catch (error) {
      return (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === "EPERM"
      );
    }
  },
  readProcessStart: (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try {
      const output = NodeChildProcess.execFileSync(
        "/bin/ps",
        ["-o", "lstart=", "-p", String(pid)],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          env: { LC_ALL: "C" },
        },
      ).trim();
      return output.length > 0 ? output : null;
    } catch {
      return null;
    }
  },
  terminateProcessGroup: (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return;
    try {
      NodeProcess.kill(-pid, "SIGTERM");
    } catch {
      try {
        NodeProcess.kill(pid, "SIGTERM");
      } catch {
        // Process already exited.
      }
    }
  },
};

function mapManualProgressDetail(raw: string, action: ForkDeviceUpdateAction): string {
  const step = raw.trim().split("|", 1)[0];
  switch (step) {
    case "1":
      return "Checking for updates…";
    case "2":
      return "Merging upstream update…";
    case "3":
      return "Building or fetching Mac app…";
    case "4":
      return action === "install_mac"
        ? "Restarting to install Mac update…"
        : "Installing Mac update…";
    default:
      return action === "install_mac" ? "Installing Mac update…" : "Checking for updates…";
  }
}

function parseManualResult(
  raw: string,
  action: ForkDeviceUpdateAction,
  finishedAt: string,
): ForkDeviceUpdateLastResult {
  const match = /\bstatus=([a-z]+)/.exec(raw);
  switch (match?.[1]) {
    case "installed":
      return { action, status: "succeeded", finishedAt, summary: "Mac update installed." };
    case "waiting":
      return {
        action,
        status: "succeeded",
        finishedAt,
        summary: "Mac update is staged and ready to install.",
      };
    case "current":
      return { action, status: "succeeded", finishedAt, summary: "Already up to date." };
    case "busy":
      return {
        action,
        status: "busy",
        finishedAt,
        summary: "Another updater run was already active.",
      };
    default:
      return {
        action,
        status: "failed",
        finishedAt,
        summary: "Update failed. Check update.log on this Mac.",
      };
  }
}

function parseIosResult(raw: string, finishedAt: string): ForkDeviceUpdateLastResult {
  const match = /\bstatus=([a-z]+)/.exec(raw);
  switch (match?.[1]) {
    case "installed":
      return {
        action: "install_iphone",
        status: "succeeded",
        finishedAt,
        summary: "iPhone update installed.",
      };
    case "current":
      return {
        action: "install_iphone",
        status: "succeeded",
        finishedAt,
        summary: "iPhone is already up to date.",
      };
    case "waiting":
      return {
        action: "install_iphone",
        status: "failed",
        finishedAt,
        summary: "iPhone update is staged, but the iPhone was unreachable.",
      };
    case "busy":
      return {
        action: "install_iphone",
        status: "busy",
        finishedAt,
        summary: "Another iPhone update run was already active.",
      };
    case "unavailable":
      return {
        action: "install_iphone",
        status: "failed",
        finishedAt,
        summary: "No paired iPhone was found on this Mac.",
      };
    case "skipped":
      return {
        action: "install_iphone",
        status: "failed",
        finishedAt,
        summary: "iPhone updates are disabled or unavailable on this Mac.",
      };
    case "timeout":
      return {
        action: "install_iphone",
        status: "failed",
        finishedAt,
        summary: "iPhone update timed out. Check update-ios-ui.log on this Mac.",
      };
    default:
      return {
        action: "install_iphone",
        status: "failed",
        finishedAt,
        summary: "iPhone update failed. Check update-ios-ui.log on this Mac.",
      };
  }
}

function defaultActiveDetail(action: ForkDeviceUpdateAction): string {
  switch (action) {
    case "check":
      return "Checking for updates…";
    case "install_mac":
      return "Restarting to install Mac update…";
    case "install_iphone":
      return "Building or installing iPhone update…";
  }
}

function startedMessage(action: ForkDeviceUpdateAction): string {
  switch (action) {
    case "check":
      return "Update check started on this Mac.";
    case "install_mac":
      return "Restarting this Mac app to install the staged update.";
    case "install_iphone":
      return "Started wireless iPhone update from this Mac.";
  }
}

export class ForkDeviceUpdates extends Context.Service<
  ForkDeviceUpdates,
  {
    /** Read the updater's atomic snapshot and current UI-triggered update status. */
    readonly read: Effect.Effect<ForkDeviceUpdatesSchema | null>;
    /** Trigger a bounded, allowlisted fork update action on macOS. */
    readonly run: (
      input: ForkDeviceUpdateRunInput,
    ) => Effect.Effect<ForkDeviceUpdateRunResult, ForkDeviceUpdateError>;
  }
>()("t3/forkDeviceUpdates") {}

export const makeForkDeviceUpdates = Effect.fn("ForkDeviceUpdates.make")(function* (
  runtime: ForkDeviceUpdateRuntime = defaultRuntime,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;

  const stateDir = env.FORK_STATE_DIR || path.join(home, "workspace", "t3code-fork-build");
  const repoDir = env.FORK_REPO_DIR || path.join(home, "workspace", "t3code-fork");
  const manualScript = path.join(repoDir, "scripts", "fork", "manual-update.sh");
  const iosScript = path.join(repoDir, "scripts", "fork", "update-ios.sh");
  const runLock = yield* Semaphore.make(1);

  const fileExists = (filePath: string) =>
    fs.stat(filePath).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );

  const readRawReport = Effect.fnUntraced(
    function* () {
      const file = path.join(stateDir, "device-updates.json");
      const info = yield* fs.stat(file);
      if (info.type !== "File" || Number(info.size) > 16_384) return null;
      return yield* decodeReport(yield* fs.readFileString(file));
    },
    Effect.orElseSucceed(() => null),
  );

  const isFetchOnlyMac = Effect.fnUntraced(function* () {
    const gitConfig = yield* fs
      .readFileString(path.join(repoDir, ".git", "config"))
      .pipe(Effect.orElseSucceed(() => ""));
    return /^\s*buildHost\s*=\s*\S+/m.test(gitConfig);
  });

  const readAvailableActions = Effect.fnUntraced(function* (
    report: ForkDeviceUpdatesSchema | null,
  ) {
    if (platform !== "darwin") return [] as ForkDeviceUpdateAction[];
    const [hasManual, hasIos, fetchOnly] = yield* Effect.all([
      fileExists(manualScript),
      fileExists(iosScript),
      isFetchOnlyMac(),
    ]);
    const actions: ForkDeviceUpdateAction[] = [];
    if (hasManual) {
      actions.push("check");
      if (report?.mac.staged !== null && report?.mac.staged !== undefined) {
        actions.push("install_mac");
      }
    }
    if (hasIos && !fetchOnly) {
      actions.push("install_iphone");
    }
    return actions;
  });

  const writeStoredAction = Effect.fnUntraced(function* (entry: StoredUiAction) {
    yield* fs.makeDirectory(stateDir, { recursive: true });
    const encoded = yield* encodeStoredAction(entry);
    const target = path.join(stateDir, UI_ACTION_FILE);
    const temp = `${target}.tmp-${entry.runId}`;
    yield* fs.writeFileString(temp, encoded);
    yield* fs.rename(temp, target);
  });

  const readStoredAction = Effect.fnUntraced(
    function* () {
      const file = path.join(stateDir, UI_ACTION_FILE);
      const info = yield* fs.stat(file);
      if (info.type !== "File" || Number(info.size) > 8_192) return null;
      return yield* decodeStoredAction(yield* fs.readFileString(file));
    },
    Effect.orElseSucceed(() => null),
  );

  const removeQuietly = (filePath: string) =>
    fs.remove(filePath, { force: true }).pipe(Effect.ignore);

  const isStoredProcessAlive = (stored: StoredUiAction): boolean => {
    if (!runtime.isPidAlive(stored.pid)) return false;
    if (stored.pidStart !== undefined && runtime.readProcessStart) {
      return runtime.readProcessStart(stored.pid) === stored.pidStart;
    }
    return true;
  };

  const reconcileControl = Effect.fnUntraced(function* (
    report: ForkDeviceUpdatesSchema | null,
  ): Effect.fn.Return<ForkDeviceUpdateControl> {
    const availableActions = yield* readAvailableActions(report);
    const stored = yield* readStoredAction();
    if (stored === null) {
      return {
        availableActions,
        activeAction: null,
        activeDetail: null,
        lastResult: null,
      };
    }
    if (stored.finished !== undefined) {
      return {
        availableActions,
        activeAction: null,
        activeDetail: null,
        lastResult: stored.finished,
      };
    }

    const nowIso = DateTime.formatIso(yield* DateTime.now).replace(/\.\d{3}Z$/, "Z");
    const progressPath = path.join(stateDir, `ui-manual-progress.${stored.runId}`);
    const resultPath =
      stored.action === "install_iphone"
        ? path.join(stateDir, `ui-ios-result.${stored.runId}`)
        : path.join(stateDir, `ui-manual-result.${stored.runId}`);

    const resultText = yield* fs.readFileString(resultPath).pipe(Effect.orElseSucceed(() => null));

    if (resultText !== null) {
      const finished =
        stored.action === "install_iphone"
          ? parseIosResult(resultText, nowIso)
          : parseManualResult(resultText, stored.action, nowIso);
      const saved = yield* writeStoredAction({ ...stored, finished }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (saved) {
        yield* removeQuietly(resultPath);
        yield* removeQuietly(progressPath);
      }
      return {
        availableActions,
        activeAction: null,
        activeDetail: null,
        lastResult: finished,
      };
    }

    if (isStoredProcessAlive(stored)) {
      const progressText =
        stored.action === "install_iphone"
          ? null
          : yield* fs.readFileString(progressPath).pipe(Effect.orElseSucceed(() => null));
      return {
        availableActions,
        activeAction: stored.action,
        activeDetail:
          progressText !== null
            ? mapManualProgressDetail(progressText, stored.action)
            : defaultActiveDetail(stored.action),
        lastResult: null,
      };
    }

    // Process exited without leaving a result file (for example, Mac app restarted mid-install).
    const finished: ForkDeviceUpdateLastResult =
      stored.action === "install_mac" && report !== null && report.mac.staged === null
        ? {
            action: "install_mac",
            status: "succeeded",
            finishedAt: nowIso,
            summary: "Mac update installed.",
          }
        : {
            action: stored.action,
            status: "failed",
            finishedAt: nowIso,
            summary: "Update ended without a summary. Check update logs on this Mac.",
          };
    const saved = yield* writeStoredAction({ ...stored, finished }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (saved) {
      yield* removeQuietly(progressPath);
    }
    return {
      availableActions,
      activeAction: null,
      activeDetail: null,
      lastResult: finished,
    };
  });

  const readEffect = Effect.fn("ForkDeviceUpdates.read")(function* () {
    return yield* runLock.withPermits(1)(
      Effect.gen(function* () {
        const report = yield* readRawReport();
        if (report === null) return null;
        const control = yield* reconcileControl(report);
        return { ...report, control };
      }),
    );
  });
  const read: ForkDeviceUpdates["Service"]["read"] = Effect.suspend(() => readEffect());

  const run: ForkDeviceUpdates["Service"]["run"] = Effect.fn("ForkDeviceUpdates.run")(function* ({
    action,
  }) {
    if (platform !== "darwin") {
      return yield* new ForkDeviceUpdateError({ reason: "unsupported" });
    }
    return yield* runLock.withPermits(1)(
      Effect.gen(function* () {
        const report = yield* readRawReport();
        const control = yield* reconcileControl(report);
        if (control.activeAction !== null) {
          return {
            started: false,
            status: "busy" as const,
            message: "An update is already running on this Mac.",
          };
        }
        if (!control.availableActions.includes(action)) {
          return {
            started: false,
            status: "unavailable" as const,
            message:
              action === "install_mac"
                ? "No Mac update is staged right now."
                : "This update action is not available on this Mac.",
          };
        }

        const now = yield* DateTime.now;
        const runId = `ui-${DateTime.toEpochMillis(now)}`;
        const startedAt = DateTime.formatIso(now).replace(/\.\d{3}Z$/, "Z");
        const logsDir = path.join(stateDir, "logs");
        yield* fs
          .makeDirectory(logsDir, { recursive: true })
          .pipe(
            Effect.mapError(
              (cause) => new ForkDeviceUpdateError({ reason: "spawn_failed", cause }),
            ),
          );

        const baseEnv: Record<string, string | undefined> = {
          ...env,
          FORK_STATE_DIR: stateDir,
        };
        const iosResultPath = path.join(stateDir, `ui-ios-result.${runId}`);
        const spawnSpec =
          action === "install_iphone"
            ? {
                command: "/bin/bash",
                args: [
                  "-c",
                  '. scripts/fork/config.sh; FORK_IOS_RESULT_FILE="$2" fork_run_with_timeout 3600 scripts/fork/update-ios.sh --now </dev/null >>"$1" 2>&1; rc=$?; if [ ! -f "$2" ]; then printf "status=%s\\n" "$([ "$rc" = 124 ] && echo timeout || echo failed)" >"$2.tmp" && mv "$2.tmp" "$2"; fi',
                  "_",
                  path.join(logsDir, "update-ios-ui.log"),
                  iosResultPath,
                ],
                cwd: repoDir,
                env: baseEnv,
              }
            : {
                command: "/bin/bash",
                args: action === "install_mac" ? [manualScript, "--restart"] : [manualScript],
                cwd: repoDir,
                env: {
                  ...baseEnv,
                  MANUAL_RUN_ID: runId,
                  MANUAL_FILE_PREFIX: "ui-manual",
                },
              };

        return yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const pid = yield* runtime.spawnDetached(spawnSpec);
            const pidStart = runtime.readProcessStart?.(pid) ?? undefined;
            const storedEntry: StoredUiAction =
              pidStart === undefined
                ? { runId, action, pid, startedAt }
                : { runId, action, pid, startedAt, pidStart };

            yield* writeStoredAction(storedEntry).pipe(
              Effect.onError(() =>
                Effect.sync(() => {
                  runtime.terminateProcessGroup?.(pid);
                }),
              ),
              Effect.mapError(
                (cause) => new ForkDeviceUpdateError({ reason: "spawn_failed", cause }),
              ),
            );

            return {
              started: true,
              status: "started" as const,
              message: startedMessage(action),
            };
          }),
        );
      }),
    );
  });

  return ForkDeviceUpdates.of({ read, run });
});

export const layer = Layer.effect(ForkDeviceUpdates, makeForkDeviceUpdates());
