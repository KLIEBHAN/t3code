import type { ForkPhonePushChannel } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { BarkEventKind } from "./policy.ts";

export interface ForkPhonePushMessage {
  readonly barkEvent: BarkEventKind;
  readonly ntfyPriority: 3 | 4;
  readonly title: string;
  readonly message: string;
}

const SEND_TIMEOUT = Duration.seconds(15);

export function shortHostLabel(hostname: string): string {
  const trimmed = hostname.trim();
  if (!trimmed) return "T3 Code";
  return trimmed.replace(/\.local$/i, "");
}

/**
 * Dispatches a push notification through the Bark and ntfy sender scripts copied outside
 * ~/Documents by scripts/fork/setup.sh. Never throws on network or configuration failures.
 */
export const sendForkPhonePush = Effect.fn("ForkPhonePush.send")(function* (
  payload: ForkPhonePushMessage,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const stateDir = env.FORK_STATE_DIR || path.join(home, "workspace", "t3code-fork-build");
  const pushDir = env.FORK_PUSH_DIR || path.join(stateDir, "push");
  const pythonPath = path.join(pushDir, "python3");
  const barkScript = path.join(pushDir, "bark", "scripts", "send.py");
  const ntfyScript = path.join(pushDir, "ntfy", "scripts", "publish.py");

  const exists = (target: string) =>
    fs.stat(target).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );

  const [hasPython, hasBark, hasNtfy] = yield* Effect.all([
    exists(pythonPath),
    exists(barkScript),
    exists(ntfyScript),
  ]);

  if (!hasPython || (!hasBark && !hasNtfy)) {
    return {
      delivered: false,
      channels: [],
      message: "Push senders not installed. Run scripts/fork/setup.sh on this Mac.",
    };
  }

  const runChannel = (channel: ForkPhonePushChannel, args: ReadonlyArray<string>) =>
    spawner
      .exitCode(
        ChildProcess.make(pythonPath, [...args], {
          stdout: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.timeoutOption(SEND_TIMEOUT),
        Effect.map((exit) => Option.isSome(exit) && Number(exit.value) === 0),
        Effect.orElseSucceed(() => false),
        Effect.map((ok) => (ok ? channel : null)),
      );

  const attempts: Array<Effect.Effect<ForkPhonePushChannel | null>> = [];
  if (hasBark) {
    attempts.push(
      runChannel("bark", [
        barkScript,
        "--event",
        payload.barkEvent,
        "--title",
        payload.title,
        "--message",
        payload.message,
      ]),
    );
  }
  if (hasNtfy) {
    attempts.push(
      runChannel("ntfy", [
        ntfyScript,
        "--priority",
        String(payload.ntfyPriority),
        "--title",
        payload.title,
        "--message",
        payload.message,
      ]),
    );
  }

  const results = yield* Effect.all(attempts, { concurrency: "unbounded" });
  const channels = results.filter((entry): entry is ForkPhonePushChannel => entry !== null);
  if (channels.length === 0) {
    return {
      delivered: false,
      channels: [],
      message: "Push delivery failed. Check Bark/ntfy credentials via scripts/fork/setup.sh.",
    };
  }
  return {
    delivered: true,
    channels,
    message: `Sent via ${channels.join(" and ")}.`,
  };
});

export const sendTestForkPhonePush = Effect.fn("ForkPhonePush.sendTest")(function* () {
  const hostname = yield* HostProcess.Hostname;
  const host = shortHostLabel(hostname);
  return yield* sendForkPhonePush({
    barkEvent: "info",
    ntfyPriority: 3,
    title: "T3 Code (Fork)",
    message: `${host}: Test push from T3 Code (Fork).`,
  });
});
