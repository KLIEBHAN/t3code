import { CommandId, ThreadId, settledHistoryRetentionDays } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";
import { planRetention } from "./retentionPlan.ts";
import { trimStoredToolOutput } from "./trimToolOutput.ts";

export class HistoryRetentionError extends Schema.TaggedError<HistoryRetentionError>()(
  "HistoryRetentionError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not trim the history of settled threads.";
  }
}

export class HistoryRetention extends Context.Service<
  HistoryRetention,
  {
    /**
     * Trims the tool output of every thread settled for longer than the
     * `settledHistoryRetentionDays` setting and deletes the subagent threads of such threads and
     * of deleted ones. The server also runs it on its own.
     */
    readonly run: Effect.Effect<PassSummary, HistoryRetentionError>;
  }
>()("t3/historyRetention/HistoryRetention") {}

interface PassSummary {
  readonly threads: number;
  readonly items: number;
  readonly bytes: number;
  /** Threads the pass logged and skipped; the next pass tries them again. */
  readonly failedThreads: number;
  readonly deletedThreads: number;
}

// The server's traces rotate away within the hour, and its log lines are not kept at all.
const PASS_LOG_FILE = "history-retention.ndjson";
const passLogLine = (
  entry: { readonly at: string; readonly durationMs: number } & (
    | PassSummary
    | { readonly error: string }
  ),
) => `${JSON.stringify(entry)}\n`;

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

const FIRST_PASS_DELAY = Duration.minutes(5);
const PASS_INTERVAL = Duration.hours(6);
const DAY_MS = 86_400_000;
// A smaller row has at most a few kilobytes to give, less than rewriting it is worth.
const MIN_PAYLOAD_BYTES = 8192;
// Both bound how long one transaction holds the writer; a single row can be megabytes of image.
const BATCH_SIZE = 8;
const BATCH_BYTES = 1024 * 1024;
// Each deletion starts a purge the pass does not pace, so a backlog drains over several passes.
const MAX_DELETIONS_PER_PASS = 100;
// Raised whenever trimToolOutput takes more than before, so finished threads are read once more.
// 2: the stored copy of a viewed image.
const TRIM_RULES = 2;

interface PlannedThread {
  readonly threadId: string;
  readonly settledAt: string | null;
  readonly rootThreadId: string | null;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* Settings.ServerSettingsService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { logsDir } = yield* ServerConfig.ServerConfig;

  /** Every thread, or with `mainThreadId` only that main thread and the threads under it. */
  const readThreads = (mainThreadId?: string) =>
    sql<{
      readonly threadId: string;
      readonly title: string;
      readonly deleted: number;
      readonly archived: number;
      readonly settledAt: string | null;
      readonly updatedAt: string;
      readonly pinned: number;
      readonly snoozed: number;
      readonly running: number;
      readonly subagent: number;
      readonly parentThreadId: string | null;
      readonly rootThreadId: string | null;
      readonly forkSourceThreadId: string | null;
    }>`
      SELECT
        thread_id AS "threadId",
        title,
        deleted_at IS NOT NULL AS deleted,
        archived_at IS NOT NULL AS archived,
        CASE WHEN json_extract(payload_json, '$.settledOverride') = 'settled'
          THEN json_extract(payload_json, '$.settledAt') END AS "settledAt",
        updated_at AS "updatedAt",
        json_extract(payload_json, '$.pinnedAt') IS NOT NULL AS pinned,
        json_extract(payload_json, '$.snoozedUntil') IS NOT NULL AS snoozed,
        -- A scheduled task can run in a thread that stays settled.
        EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs AS run
          WHERE run.thread_id = thread.thread_id
            AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        ) AS running,
        COALESCE(json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent', 0)
          AS subagent,
        json_extract(payload_json, '$.lineage.parentThreadId') AS "parentThreadId",
        json_extract(payload_json, '$.lineage.rootThreadId') AS "rootThreadId",
        CASE WHEN json_extract(payload_json, '$.forkedFrom.type') = 'run'
          THEN json_extract(payload_json, '$.forkedFrom.threadId') END AS "forkSourceThreadId"
      FROM orchestration_v2_projection_threads AS thread
      WHERE json_valid(payload_json) AND ${
        mainThreadId === undefined
          ? sql`1 = 1`
          : // The second term is the expression of upstream's root thread index.
            sql`(thread_id = ${mainThreadId} OR CASE WHEN json_valid(payload_json)
              THEN json_extract(payload_json, '$.lineage.rootThreadId') END = ${mainThreadId})`
      }
    `.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          ...row,
          deleted: row.deleted === 1,
          archived: row.archived === 1,
          pinned: row.pinned === 1,
          snoozed: row.snoozed === 1,
          running: row.running === 1,
          subagent: row.subagent === 1,
        })),
      ),
    );

  // Not a migration: upstream numbers those, and a fork migration would take a number it uses next.
  const ensureDoneTable = Effect.gen(function* () {
    yield* sql`
      CREATE TABLE IF NOT EXISTS fork_history_retention (
        thread_id TEXT PRIMARY KEY,
        settled_at TEXT NOT NULL,
        rules INTEGER NOT NULL DEFAULT 1
      ) WITHOUT ROWID
    `;
    // The table's first version had no column for the rules a thread was trimmed by.
    const rules = yield* sql`
      SELECT 1 FROM pragma_table_info('fork_history_retention') WHERE name = 'rules'
    `;
    if (rules.length === 0) {
      yield* sql`ALTER TABLE fork_history_retention ADD COLUMN rules INTEGER NOT NULL DEFAULT 1`;
    }
  });

  /**
   * The time a thread must be settled before, or null while the setting is off. Read for every
   * thread and batch, so turning the setting off or raising it stops a pass that is under way.
   */
  const settledBefore = (passStartedAt: number) =>
    settings.getSettings.pipe(
      Effect.map((current) => {
        const days = settledHistoryRetentionDays(current);
        return days === null ? null : passStartedAt - days * DAY_MS;
      }),
    );

  /**
   * Plans the thread's family again: the pass rests between threads and batches, and meanwhile a
   * thread can be continued, a thread above it pinned, or a fork or side chat of it opened. Run
   * forks, side chats, and subagent threads all stay in the family.
   */
  const stillPlanned = Effect.fn("HistoryRetention.stillPlanned")(function* (
    plan: "trim" | "remove",
    thread: PlannedThread,
    passStartedAt: number,
  ) {
    const before = yield* settledBefore(passStartedAt);
    if (before === null) return false;
    const family = yield* readThreads(thread.rootThreadId ?? thread.threadId);
    return planRetention(family, before)[plan].some(
      (current) => current.threadId === thread.threadId && current.settledAt === thread.settledAt,
    );
  });

  // Inline items are read too: trimToolOutput takes the stored copy of a viewed image from them.
  const trimmable = (threadId: string) => sql`
    thread_id = ${threadId}
    AND type IN ('command_execution', 'dynamic_tool')
    AND status NOT IN ('pending', 'running', 'waiting')
    AND octet_length(payload_json) > ${MIN_PAYLOAD_BYTES}
  `;

  /** Undefined when the thread changed during the pass; a later pass takes it again. */
  const trimThread = Effect.fn("HistoryRetention.trimThread")(function* (
    thread: PlannedThread,
    passStartedAt: number,
    rest: Effect.Effect<void>,
  ) {
    const candidates = yield* sql<{ readonly rowid: number; readonly bytes: number }>`
      SELECT rowid, octet_length(payload_json) AS bytes
      FROM orchestration_v2_projection_turn_items
      WHERE ${trimmable(thread.threadId)}
    `.pipe(NodeSqliteClient.readOnly);
    let items = 0;
    let bytes = 0;
    for (let next = 0; next < candidates.length;) {
      const batch: Array<number> = [];
      for (
        let batchBytes = 0;
        next < candidates.length && batch.length < BATCH_SIZE && batchBytes < BATCH_BYTES;
        next += 1
      ) {
        batch.push(candidates[next]!.rowid);
        batchBytes += candidates[next]!.bytes;
      }
      const unchanged = yield* sql.withTransaction(
        Effect.gen(function* () {
          if (!(yield* stillPlanned("trim", thread, passStartedAt))) return false;
          // The row ids come from an earlier read, so the row is matched again.
          const rows = yield* sql<{
            readonly rowid: number;
            readonly payload_json: string;
            readonly inline: number;
          }>`
            SELECT rowid, payload_json, inline_work_output AS inline
            FROM orchestration_v2_projection_turn_items
            WHERE rowid IN ${sql.in(batch)} AND ${trimmable(thread.threadId)}
          `;
          for (const row of rows) {
            const trimmed = trimStoredToolOutput(row.payload_json, row.inline === 1);
            if (trimmed === undefined) continue;
            // json_set leaves every other field of the stored item byte for byte.
            const [written] = yield* sql<{ readonly bytes: number }>`
              UPDATE orchestration_v2_projection_turn_items
              SET payload_json = ${
                trimmed.outputIndicatesFailure
                  ? sql`json_set(payload_json, '$.output', json(${trimmed.outputJson}), '$.outputIndicatesFailure', json('true'))`
                  : sql`json_set(payload_json, '$.output', json(${trimmed.outputJson}))`
              }
              WHERE rowid = ${row.rowid}
              RETURNING octet_length(payload_json) AS bytes
            `;
            items += 1;
            bytes += Buffer.byteLength(row.payload_json, "utf8") - (written?.bytes ?? 0);
          }
          return true;
        }),
      );
      if (!unchanged) return undefined;
      // Never hold the transaction across a yield or a rest.
      yield* Effect.yieldNow;
      yield* rest;
    }
    return { items, bytes };
  });

  /**
   * Deletes a subagent thread as the user would, so the delete's own purge frees its rows. The
   * main thread keeps the task and its result. False when the thread changed since the plan.
   */
  const removeThread = Effect.fn("HistoryRetention.removeThread")(function* (
    thread: PlannedThread,
    passStartedAt: number,
  ) {
    const settledAt = thread.settledAt === null ? undefined : DateTime.make(thread.settledAt);
    if (
      settledAt === undefined ||
      Option.isNone(settledAt) ||
      !(yield* stillPlanned("remove", thread, passStartedAt).pipe(NodeSqliteClient.readOnly))
    ) {
      return false;
    }
    // The orchestrator checks the thread itself once more under its locks; a retry after a
    // refusal needs a command id of its own.
    const { storedEvents } = yield* threadManagement.dispatch({
      type: "thread.delete",
      commandId: CommandId.make(`history-retention:delete:${thread.threadId}:${passStartedAt}`),
      threadId: ThreadId.make(thread.threadId),
      onlyIfSettledAt: settledAt.value,
    });
    return storedEvents.length > 0;
  });

  const pass = Effect.fn("HistoryRetention.pass")(
    function* (rest: Effect.Effect<void>) {
      const passStartedAt = yield* Clock.currentTimeMillis;
      const summary = { threads: 0, items: 0, bytes: 0, failedThreads: 0, deletedThreads: 0 };
      const before = yield* settledBefore(passStartedAt);
      if (before === null) return summary;
      const { trim: past, remove } = planRetention(
        yield* readThreads().pipe(NodeSqliteClient.readOnly),
        before,
      );
      for (const thread of remove) {
        if (summary.deletedThreads === MAX_DELETIONS_PER_PASS) break;
        if ((yield* settledBefore(passStartedAt)) === null) break;
        const removed = yield* removeThread(thread, passStartedAt).pipe(
          // One thread that cannot be deleted must not keep the rest.
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not delete a subagent thread past its retention", {
              threadId: thread.threadId,
              cause,
            }).pipe(Effect.as("failed" as const)),
          ),
        );
        if (removed === "failed") summary.failedThreads += 1;
        else if (removed) summary.deletedThreads += 1;
        yield* rest;
      }
      if (past.length === 0) return summary;
      yield* ensureDoneTable;
      const done = new Map(
        (yield* sql<{ readonly thread_id: string; readonly settled_at: string }>`
          SELECT thread_id, settled_at FROM fork_history_retention WHERE rules >= ${TRIM_RULES}
        `).map((row) => [row.thread_id, row.settled_at]),
      );
      for (const thread of past) {
        // A thread settled again since has new output to trim, as has one trimmed by older rules.
        if (done.get(thread.threadId) === thread.settledAt) continue;
        if ((yield* settledBefore(passStartedAt)) === null) break;
        const trimmed = yield* trimThread(thread, passStartedAt, rest).pipe(
          // One thread that cannot be trimmed must not keep the ones after it, pass after pass.
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not trim a settled thread", {
              threadId: thread.threadId,
              cause,
            }).pipe(Effect.as("failed" as const)),
          ),
        );
        // Also after a thread that failed, so a pass in which every thread fails is paced too.
        yield* rest;
        if (trimmed === "failed") summary.failedThreads += 1;
        if (trimmed === undefined || trimmed === "failed") continue;
        yield* sql`
          INSERT INTO fork_history_retention (thread_id, settled_at, rules)
          VALUES (${thread.threadId}, ${thread.settledAt}, ${TRIM_RULES})
          ON CONFLICT(thread_id) DO UPDATE SET
            settled_at = excluded.settled_at, rules = excluded.rules
        `;
        if (trimmed.items === 0) continue;
        summary.threads += 1;
        summary.items += trimmed.items;
        summary.bytes += trimmed.bytes;
      }
      yield* sql`
        DELETE FROM fork_history_retention
        WHERE thread_id NOT IN (
          SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL
        )
      `;
      return summary;
    },
    Effect.mapError((cause) => new HistoryRetentionError({ cause })),
  );

  /** A pass that leaves one line in the T3 home's logs when it ends; a shutdown leaves none. */
  const recordedPass = Effect.fn("HistoryRetention.recordedPass")(function* (
    rest: Effect.Effect<void>,
  ) {
    const startedAt = yield* DateTime.now;
    const exit = yield* Effect.exit(pass(rest));
    const entry = {
      at: DateTime.formatIso(startedAt),
      durationMs: (yield* Clock.currentTimeMillis) - DateTime.toEpochMillis(startedAt),
    };
    yield* fs.makeDirectory(logsDir, { recursive: true }).pipe(
      Effect.andThen(
        fs.writeFileString(
          path.join(logsDir, PASS_LOG_FILE),
          passLogLine(
            Exit.isSuccess(exit)
              ? { ...entry, ...exit.value }
              : { ...entry, error: failureMessages(exit.cause) },
          ),
          { flag: "a" },
        ),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("Could not record the history retention pass", { cause }),
      ),
    );
    return yield* exit;
  });

  const scheduledPass = Effect.gen(function* () {
    let sliceStarted = yield* Clock.monotonicTimeNanos;
    // Background maintenance stays at 10% duty, as DatabaseStorage's compaction does.
    const rest = Effect.gen(function* () {
      const elapsed = (yield* Clock.monotonicTimeNanos) - sliceStarted;
      if (elapsed < 25_000_000n) return;
      yield* Effect.sleep((Number(elapsed) / 1_000_000) * 9);
      sliceStarted = yield* Clock.monotonicTimeNanos;
    });
    const summary = yield* recordedPass(rest);
    if (summary.items > 0 || summary.deletedThreads > 0) {
      yield* Effect.logInfo("Trimmed settled thread history", summary);
    }
  }).pipe(
    // A defect must not end the schedule either.
    Effect.catchCause((cause) =>
      Effect.logWarning("Settled thread history trim failed", { cause }),
    ),
  );

  yield* forkParked(
    Effect.sleep(FIRST_PASS_DELAY).pipe(
      Effect.andThen(scheduledPass.pipe(Effect.repeat(Schedule.spaced(PASS_INTERVAL)))),
    ),
  );

  return HistoryRetention.of({ run: recordedPass(Effect.void) });
});

export const layer = Layer.effect(HistoryRetention, make);
