import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";

/**
 * What failed, down its chain of causes and without stacks: the outermost error only says that
 * the pass failed, and its stack alone would fill the line.
 */
function failureMessages(cause: Cause.Cause<unknown>): string {
  const messages: Array<string> = [];
  let failure: unknown = Cause.squash(cause);
  for (let depth = 0; failure !== undefined && failure !== null && depth < 8; depth += 1) {
    const name =
      Predicate.hasProperty(failure, "_tag") && typeof failure._tag === "string"
        ? failure._tag
        : failure instanceof Error
          ? failure.name
          : typeof failure;
    messages.push(`${name}: ${failure instanceof Error ? failure.message : String(failure)}`);
    failure = Predicate.hasProperty(failure, "cause") ? failure.cause : undefined;
  }
  return messages.join(" <- ").slice(0, 600);
}

const passLogLine = (entry: object) => `${JSON.stringify(entry)}\n`;

/**
 * Appends one line for a pass that ended to `file` in the T3 home's logs, with its start,
 * duration, and counts, or the error that ended it. The server's traces rotate away within the
 * hour, and its log lines are not kept at all.
 */
export const appendPassLog = Effect.fnUntraced(function* (
  log: {
    readonly fs: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly logsDir: string;
    readonly file: string;
  },
  startedAt: DateTime.Utc,
  exit: Exit.Exit<object, unknown>,
) {
  const entry = {
    at: DateTime.formatIso(startedAt),
    durationMs: (yield* Clock.currentTimeMillis) - DateTime.toEpochMillis(startedAt),
    ...(Exit.isSuccess(exit) ? exit.value : { error: failureMessages(exit.cause) }),
  };
  yield* log.fs.makeDirectory(log.logsDir, { recursive: true }).pipe(
    Effect.andThen(
      log.fs.writeFileString(log.path.join(log.logsDir, log.file), passLogLine(entry), {
        flag: "a",
      }),
    ),
    Effect.catch((cause) => Effect.logWarning("Could not record a retention pass", { cause })),
  );
});
