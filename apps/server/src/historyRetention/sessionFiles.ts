import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { DELETED_THREAD_TITLE } from "../orchestration-v2/ProjectionMaintenance.ts";
import {
  antigravityManagedPath,
  antigravityProfileRoot,
} from "../provider/acp/AntigravityProfilePaths.ts";
import * as Settings from "../serverSettings.ts";
import { appendPassLog } from "./passLog.ts";

const PASS_LOG_FILE = "antigravity-session-files.ndjson";
// A deleted thread's agent process may hold its session a while longer, and write to it.
const DAY_MS = 86_400_000;
const RELEASED_FOR_MS = DAY_MS;
// T3 reads Antigravity's usage from the session databases at every scan and saves none of it.
// The usage views show up to 90 days and read files written up to 36 hours outside their window.
const USAGE_VIEW_DAYS = 90;
const USAGE_READ_SLACK_DAYS = 2;
// What upstream's `removeAntigravitySessionFiles` takes for a session of its own.
const CONVERSATION_SUFFIXES = [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"];
const SESSION_ID_LENGTH = 36;
const isSessionId = Schema.is(Schema.String.check(Schema.isUUID(4)));

export interface SessionReference {
  readonly sessionId: string;
  /** Null when the row names no thread; such a session stays. */
  readonly threadId: string | null;
}

export interface ReferencingThread {
  readonly threadId: string;
  readonly title: string;
  readonly deletedAt: string | null;
  /** The thread still has runs, which the purge removes. */
  readonly hasRuns: boolean;
  /** A thread that still has its content started this one as its agent's own subagent. */
  readonly nativeChild: boolean;
}

/**
 * The native sessions that no thread needs any more: every thread that names one was deleted
 * before `beforeMs` and has been purged. Upstream's purge sets the placeholder title last, and
 * only once no living thread (a run fork, a parent waiting for its task) reads the deleted one.
 */
export function releasedSessions(
  references: ReadonlyArray<SessionReference>,
  threads: ReadonlyArray<ReferencingThread>,
  beforeMs: number,
): ReadonlySet<string> {
  const purged = new Set<string>();
  for (const thread of threads) {
    if (
      thread.deletedAt !== null &&
      Date.parse(thread.deletedAt) < beforeMs &&
      thread.title === DELETED_THREAD_TITLE &&
      // A user can give a thread that title too.
      !thread.hasRuns &&
      // The agent resumes its own subagents with the parent's session.
      !thread.nativeChild
    ) {
      purged.add(thread.threadId);
    }
  }
  const released = new Set<string>();
  const needed = new Set<string>();
  for (const { sessionId, threadId } of references) {
    (threadId !== null && purged.has(threadId) ? released : needed).add(sessionId);
  }
  for (const sessionId of needed) released.delete(sessionId);
  return released;
}

export interface SessionFilesSummary {
  /** Sessions the pass removed files of, and the bytes those held. */
  readonly sessions: number;
  readonly bytes: number;
  /** Released sessions whose database stays while the usage history still counts it. */
  readonly usageSessions: number;
  /** Released sessions written to within the last day; a later pass takes them. */
  readonly recentSessions: number;
  readonly failedSessions: number;
  /** Sessions on disk that no thread names, such as an agent's own subagents. They stay. */
  readonly unreferencedSessions: number;
}

/**
 * Builds the pass that removes the Antigravity session files of deleted threads from the
 * profiles T3 keeps under `providers/antigravity`. Undefined while the setting is off. Each pass
 * that ran leaves one line in the T3 home's logs.
 */
export const makePass = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* Settings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir, logsDir } = yield* ServerConfig.ServerConfig;
  const enabled = settings.getSettings.pipe(
    Effect.map((current) => current.antigravitySessionFilesOnDelete === true),
  );

  // No json_valid guard: a row that cannot be read fails the pass, so its session stays.
  const readReferences = sql<SessionReference>`
    SELECT
      thread_id AS "threadId",
      json_extract(payload_json, '$.nativeThreadRef.nativeId') AS "sessionId"
    FROM orchestration_v2_projection_provider_threads
    WHERE json_extract(payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
    UNION
    -- A recovery gives the provider thread a new session; the attempt keeps the one it ran in.
    SELECT thread_id, json_extract(payload_json, '$.nativeThreadId')
    FROM orchestration_v2_projection_run_attempts
    WHERE json_extract(payload_json, '$.nativeThreadId') IS NOT NULL
  `.pipe(NodeSqliteClient.readOnly);

  // Living threads are left out: a session one of them names is needed whatever else holds.
  const readDeletedThreads = sql<{
    readonly threadId: string;
    readonly title: string;
    readonly deletedAt: string;
    readonly hasRuns: number;
    readonly nativeChild: number;
  }>`
    SELECT
      thread_id AS "threadId",
      title,
      deleted_at AS "deletedAt",
      EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs AS run
        WHERE run.thread_id = thread.thread_id
      ) AS "hasRuns",
      -- The row belongs to the parent and goes with the parent's purge.
      EXISTS (
        SELECT 1 FROM orchestration_v2_projection_subagents AS task
        WHERE task.child_thread_id = thread.thread_id AND task.origin = 'provider_native'
      ) AS "nativeChild"
    FROM orchestration_v2_projection_threads AS thread
    WHERE deleted_at IS NOT NULL
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) =>
      rows.map((row) => ({
        ...row,
        hasRuns: row.hasRuns === 1,
        nativeChild: row.nativeChild === 1,
      })),
    ),
  );

  /** The session ids with an entry in a profile's `conversations` or `brain` folder. */
  const sessionsOnDisk = Effect.fnUntraced(function* (profilesRoot: string, profile: string) {
    const sessionIds = new Set<string>();
    for (const folder of ["conversations", "brain"]) {
      const directory = yield* Effect.promise(() =>
        antigravityManagedPath(profilesRoot, [profile, "antigravity-acp", folder], "directory"),
      );
      if (directory === undefined) continue;
      for (const name of yield* fs.readDirectory(directory.path)) {
        const sessionId = name.slice(0, SESSION_ID_LENGTH);
        if (
          (name.length === SESSION_ID_LENGTH || name[SESSION_ID_LENGTH] === ".") &&
          isSessionId(sessionId)
        ) {
          sessionIds.add(sessionId);
        }
      }
    }
    return sessionIds;
  });

  /**
   * "recent" for a session something wrote to since `beforeMs`, undefined when none of its
   * entries is the session's own. Its database stays until last written before `databaseBeforeMs`.
   */
  const removeSession = Effect.fnUntraced(function* (
    profilesRoot: string,
    profile: string,
    sessionId: string,
    beforeMs: number,
    databaseBeforeMs: number,
  ) {
    // Every entry is proven to sit at its literal path: a link could lead out of the profile.
    const managed = (segments: ReadonlyArray<string>, kind: "file" | "directory") =>
      Effect.promise(() =>
        antigravityManagedPath(profilesRoot, [profile, "antigravity-acp", ...segments], kind),
      );
    const databases = [];
    for (const suffix of CONVERSATION_SUFFIXES) {
      const file = yield* managed(["conversations", `${sessionId}${suffix}`], "file");
      if (file !== undefined) databases.push(file);
    }
    const annotation = yield* managed(["annotations", `${sessionId}.pbtxt`], "file");
    const brain = yield* managed(["brain", sessionId], "directory");
    if (databases.length === 0 && annotation === undefined && brain === undefined) return undefined;
    const databaseWrittenMs = Math.max(0, ...databases.map((file) => file.info.mtimeMs));
    let bytes = annotation?.info.size ?? 0;
    let writtenMs = Math.max(
      databaseWrittenMs,
      annotation?.info.mtimeMs ?? 0,
      brain?.info.mtimeMs ?? 0,
    );
    if (brain !== undefined) {
      // A parent writes to its subagent's folders without touching the folder above them.
      for (const entry of yield* fs.readDirectory(brain.path, { recursive: true })) {
        const info = yield* fs.stat(path.join(brain.path, entry)).pipe(Effect.option);
        // A link whose target is gone cannot be read, and nothing was written through it.
        if (Option.isNone(info)) continue;
        if (info.value.type === "File") bytes += Number(info.value.size);
        writtenMs = Math.max(
          writtenMs,
          Option.match(info.value.mtime, {
            onNone: () => Number.POSITIVE_INFINITY,
            onSome: (mtime) => mtime.getTime(),
          }),
        );
      }
    }
    if (writtenMs >= beforeMs) return "recent" as const;
    if (brain !== undefined) yield* fs.remove(brain.path, { recursive: true });
    if (annotation !== undefined) yield* fs.remove(annotation.path);
    const keepsDatabase = databases.length > 0 && databaseWrittenMs >= databaseBeforeMs;
    if (!keepsDatabase) {
      for (const file of databases) {
        yield* fs.remove(file.path);
        bytes += file.info.size;
      }
    }
    return {
      bytes,
      keepsDatabase,
      removed: brain !== undefined || annotation !== undefined || !keepsDatabase,
    };
  });

  const pass = Effect.fn("HistoryRetention.sessionFilesPass")(function* () {
    const summary = {
      sessions: 0,
      bytes: 0,
      usageSessions: 0,
      recentSessions: 0,
      failedSessions: 0,
      unreferencedSessions: 0,
    };
    const profilesRoot = yield* Effect.promise(() =>
      antigravityProfileRoot(path.join(stateDir, "providers", "antigravity")),
    );
    if (profilesRoot === undefined) return summary;
    const now = yield* Clock.currentTimeMillis;
    const beforeMs = now - RELEASED_FOR_MS;
    const usageDays = (yield* settings.getSettings).usageHistoryRetentionDays;
    const databaseBeforeMs =
      usageDays === "unlimited"
        ? Number.NEGATIVE_INFINITY
        : now - (Math.max(usageDays, USAGE_VIEW_DAYS) + USAGE_READ_SLACK_DAYS) * DAY_MS;
    const references = yield* readReferences;
    const referenced = new Set(references.map((reference) => reference.sessionId));
    const released = releasedSessions(references, yield* readDeletedThreads, beforeMs);
    for (const profile of yield* fs.readDirectory(profilesRoot)) {
      for (const sessionId of yield* sessionsOnDisk(profilesRoot, profile)) {
        if (!referenced.has(sessionId)) summary.unreferencedSessions += 1;
        if (!released.has(sessionId)) continue;
        // Turning the setting off stops a pass that is under way.
        if (!(yield* enabled)) return summary;
        const removed = yield* removeSession(
          profilesRoot,
          profile,
          sessionId,
          beforeMs,
          databaseBeforeMs,
        ).pipe(
          // One session that cannot be removed must not keep the rest.
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not remove the session files of a deleted thread", {
              sessionId,
              cause,
            }).pipe(Effect.as("failed" as const)),
          ),
        );
        if (removed === "failed") summary.failedSessions += 1;
        else if (removed === "recent") summary.recentSessions += 1;
        else if (removed !== undefined) {
          if (removed.removed) summary.sessions += 1;
          if (removed.keepsDatabase) summary.usageSessions += 1;
          summary.bytes += removed.bytes;
        }
        yield* Effect.yieldNow;
      }
    }
    return summary satisfies SessionFilesSummary;
  });

  return Effect.gen(function* () {
    if (!(yield* enabled)) return undefined;
    const startedAt = yield* DateTime.now;
    const exit = yield* Effect.exit(pass());
    yield* appendPassLog({ fs, path, logsDir, file: PASS_LOG_FILE }, startedAt, exit);
    return yield* exit;
  });
});
