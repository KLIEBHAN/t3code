import { CommandId, ThreadId, settledHistoryRetentionDays } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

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
    readonly run: Effect.Effect<
      {
        readonly threads: number;
        readonly items: number;
        readonly bytes: number;
        readonly deletedThreads: number;
      },
      HistoryRetentionError
    >;
  }
>()("t3/historyRetention/HistoryRetention") {}

const FIRST_PASS_DELAY = Duration.minutes(5);
const PASS_INTERVAL = Duration.hours(6);
const DAY_MS = 86_400_000;
// A smaller row has at most a few kilobytes to give, less than rewriting it is worth.
const MIN_PAYLOAD_BYTES = 8192;
// Bounds how long one transaction holds the writer; a single row can be megabytes of image.
const BATCH_SIZE = 8;
// Each deletion starts a purge the pass does not pace, so a backlog drains over several passes.
const MAX_DELETIONS_PER_PASS = 100;

interface PlannedThread {
  readonly threadId: string;
  readonly settledAt: string | null;
  readonly rootThreadId: string | null;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* Settings.ServerSettingsService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;

  /** Every thread, or with `mainThreadId` only that main thread and the threads under it. */
  const readThreads = (mainThreadId?: string) =>
    sql<{
      readonly threadId: string;
      readonly title: string;
      readonly deleted: number;
      readonly archived: number;
      readonly settledAt: string | null;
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
  const ensureDoneTable = sql`
    CREATE TABLE IF NOT EXISTS fork_history_retention (
      thread_id TEXT PRIMARY KEY,
      settled_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;

  /**
   * Plans the thread's family again: the pass rests between threads and batches, and meanwhile a
   * thread can be continued, its main thread pinned, or a fork or side chat of it opened. Run
   * forks, side chats, and subagent threads all stay in the family.
   */
  const stillPlanned = Effect.fn("HistoryRetention.stillPlanned")(function* (
    plan: "trim" | "remove",
    thread: PlannedThread,
    settledBefore: number,
  ) {
    const family = yield* readThreads(thread.rootThreadId ?? thread.threadId);
    return planRetention(family, settledBefore)[plan].some(
      (current) => current.threadId === thread.threadId && current.settledAt === thread.settledAt,
    );
  });

  /** Undefined when the thread changed during the pass; a later pass takes it again. */
  const trimThread = Effect.fn("HistoryRetention.trimThread")(function* (
    thread: PlannedThread,
    settledBefore: number,
    rest: Effect.Effect<void>,
  ) {
    const candidates = yield* sql<{ readonly rowid: number }>`
      SELECT rowid FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${thread.threadId}
        AND type IN ('command_execution', 'dynamic_tool')
        AND status NOT IN ('pending', 'running', 'waiting')
        -- What the chat shows inline (rendered pages, viewed images, sent messages) stays whole.
        AND inline_work_output = 0
        AND octet_length(payload_json) > ${MIN_PAYLOAD_BYTES}
    `.pipe(NodeSqliteClient.readOnly);
    let items = 0;
    let bytes = 0;
    for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
      const batch = candidates.slice(offset, offset + BATCH_SIZE).map((row) => row.rowid);
      const unchanged = yield* sql.withTransaction(
        Effect.gen(function* () {
          if (!(yield* stillPlanned("trim", thread, settledBefore))) return false;
          const rows = yield* sql<{ readonly rowid: number; readonly payload_json: string }>`
            SELECT rowid, payload_json FROM orchestration_v2_projection_turn_items
            WHERE rowid IN ${sql.in(batch)}
          `;
          for (const row of rows) {
            const trimmed = trimStoredToolOutput(row.payload_json);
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
    settledBefore: number,
  ) {
    const settledAt = thread.settledAt === null ? undefined : DateTime.make(thread.settledAt);
    if (
      settledAt === undefined ||
      Option.isNone(settledAt) ||
      !(yield* stillPlanned("remove", thread, settledBefore).pipe(NodeSqliteClient.readOnly))
    ) {
      return false;
    }
    // The orchestrator checks the thread itself once more under its locks; a retry after a
    // refusal needs a command id of its own.
    const { storedEvents } = yield* threadManagement.dispatch({
      type: "thread.delete",
      commandId: CommandId.make(`history-retention:delete:${thread.threadId}:${settledBefore}`),
      threadId: ThreadId.make(thread.threadId),
      onlyIfSettledAt: settledAt.value,
    });
    return storedEvents.length > 0;
  });

  const pass = Effect.fn("HistoryRetention.pass")(
    function* (rest: Effect.Effect<void>) {
      const days = settledHistoryRetentionDays(yield* settings.getSettings);
      const summary = { threads: 0, items: 0, bytes: 0, deletedThreads: 0 };
      if (days === null) return summary;
      const settledBefore = (yield* Clock.currentTimeMillis) - days * DAY_MS;
      const { trim: past, remove } = planRetention(
        yield* readThreads().pipe(NodeSqliteClient.readOnly),
        settledBefore,
      );
      for (const thread of remove) {
        if (summary.deletedThreads === MAX_DELETIONS_PER_PASS) break;
        const removed = yield* removeThread(thread, settledBefore).pipe(
          // One thread that cannot be deleted must not keep the rest.
          Effect.catch((cause) =>
            Effect.logWarning("Could not delete a subagent thread past its retention", {
              threadId: thread.threadId,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );
        if (removed) summary.deletedThreads += 1;
        yield* rest;
      }
      if (past.length === 0) return summary;
      yield* ensureDoneTable;
      const done = new Map(
        (yield* sql<{ readonly thread_id: string; readonly settled_at: string }>`
          SELECT thread_id, settled_at FROM fork_history_retention
        `).map((row) => [row.thread_id, row.settled_at]),
      );
      for (const thread of past) {
        // A thread settled again since has new output to trim.
        if (done.get(thread.threadId) === thread.settledAt) continue;
        const trimmed = yield* trimThread(thread, settledBefore, rest);
        if (trimmed === undefined) continue;
        yield* sql`
          INSERT INTO fork_history_retention (thread_id, settled_at)
          VALUES (${thread.threadId}, ${thread.settledAt})
          ON CONFLICT(thread_id) DO UPDATE SET settled_at = excluded.settled_at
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

  const scheduledPass = Effect.gen(function* () {
    let sliceStarted = yield* Clock.monotonicTimeNanos;
    // Background maintenance stays at 10% duty, as DatabaseStorage's compaction does.
    const rest = Effect.gen(function* () {
      const elapsed = (yield* Clock.monotonicTimeNanos) - sliceStarted;
      if (elapsed < 25_000_000n) return;
      yield* Effect.sleep((Number(elapsed) / 1_000_000) * 9);
      sliceStarted = yield* Clock.monotonicTimeNanos;
    });
    const summary = yield* pass(rest);
    if (summary.items > 0 || summary.deletedThreads > 0) {
      yield* Effect.logInfo("Trimmed settled thread history", summary);
    }
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Settled thread history trim failed", { cause })),
  );

  yield* forkParked(
    Effect.sleep(FIRST_PASS_DELAY).pipe(
      Effect.andThen(scheduledPass.pipe(Effect.repeat(Schedule.spaced(PASS_INTERVAL)))),
    ),
  );

  return HistoryRetention.of({ run: pass(Effect.void) });
});

export const layer = Layer.effect(HistoryRetention, make);
