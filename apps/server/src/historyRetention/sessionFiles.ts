import { ProviderSessionId, settledHistoryRetentionDays } from "@t3tools/contracts";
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
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import {
  antigravityManagedPath,
  antigravityProfileRoot,
} from "../provider/acp/AntigravityProfilePaths.ts";
import * as Settings from "../serverSettings.ts";
import { appendPassLog } from "./passLog.ts";
import { type RetentionThread, settledPastRetention } from "./retentionPlan.ts";

const PASS_LOG_FILE = "antigravity-session-files.ndjson";
// A deleted or settled thread's agent process may hold its session a while longer, and write to it.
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
const EMPTY_SET: ReadonlySet<string> = new Set();

export interface SessionReference {
  readonly sessionId: string;
  /** Null when the row names no thread; such a session stays. */
  readonly threadId: string | null;
  /** Provider session bound to this provider thread, when the reference came from one. */
  readonly providerSessionId?: string | null;
}

export interface NativeSubagentLink {
  readonly parentThreadId: string;
  readonly childThreadId: string | null;
}

export interface ReferencingThread extends RetentionThread {
  readonly deletedAt: string | null;
  /** The thread still has runs, which the purge removes. */
  readonly hasRuns: boolean;
  /** The thread has pending background tasks or unfinished subagents. */
  readonly hasPendingWork: boolean;
  /** A usage-limit reset still holds this thread for automatic recovery. */
  readonly heldForLimitRecovery: boolean;
}

export interface ReleasePolicy {
  /** Threads deleted and purged before this epoch ms may release their session; null when off. */
  readonly deletedBeforeMs: number | null;
  /** Settled idle threads unchanged since before this epoch ms may release; null when off. */
  readonly settledBeforeMs: number | null;
  /** Provider sessions currently live or starting/running in the server. */
  readonly liveProviderSessionIds?: ReadonlySet<string>;
  /** Threads with a provider session that is currently live or starting/running. */
  readonly liveThreadIds?: ReadonlySet<string>;
  /** Parent -> child links for `provider_native` subagents still present in the database. */
  readonly nativeSubagents?: ReadonlyArray<NativeSubagentLink>;
}

interface ReleasedSessionPlan {
  needsDelete: boolean;
  needsSettle: boolean;
  readonly settledThreadIds: Array<string>;
  readonly providerSessionIds: Array<string>;
}

const isPurgedDeleted = (thread: ReferencingThread) =>
  thread.deleted &&
  thread.deletedAt !== null &&
  thread.title === DELETED_THREAD_TITLE &&
  // A user can give a thread that title too.
  !thread.hasRuns;

function planReleasedSessions(
  references: ReadonlyArray<SessionReference>,
  threads: ReadonlyArray<ReferencingThread>,
  policy: ReleasePolicy,
): ReadonlyMap<string, ReleasedSessionPlan> {
  const purged = new Set<string>();
  if (policy.deletedBeforeMs !== null) {
    for (const thread of threads) {
      if (isPurgedDeleted(thread) && Date.parse(thread.deletedAt!) < policy.deletedBeforeMs) {
        purged.add(thread.threadId);
      }
    }
  }

  const liveThreads = policy.liveThreadIds ?? EMPTY_SET;
  const settled = new Set<string>();
  if (policy.settledBeforeMs !== null) {
    const effectiveThreads = threads.map((thread) =>
      thread.hasPendingWork || thread.heldForLimitRecovery || liveThreads.has(thread.threadId)
        ? { ...thread, running: true }
        : thread,
    );
    for (const threadId of settledPastRetention(effectiveThreads, policy.settledBeforeMs)) {
      settled.add(threadId);
    }
  }

  const byId = new Map(threads.map((thread) => [thread.threadId, thread]));
  const eligible = (threadId: string) => purged.has(threadId) || settled.has(threadId);
  const nativeLinks = policy.nativeSubagents ?? [];
  for (let changed = true; changed;) {
    changed = false;
    for (const link of nativeLinks) {
      // The parent still has its content and resumes its own subagents with its own session.
      if (!eligible(link.parentThreadId) && link.childThreadId !== null) {
        changed = purged.delete(link.childThreadId) || changed;
        changed = settled.delete(link.childThreadId) || changed;
      }
      // A living or unpurged native subagent still reads records under its parent's brain folder.
      if (settled.has(link.parentThreadId) && link.childThreadId !== null) {
        const child = byId.get(link.childThreadId);
        if (!eligible(link.childThreadId) && (child === undefined || !isPurgedDeleted(child))) {
          changed = settled.delete(link.parentThreadId) || changed;
        }
      }
    }
    for (const thread of threads) {
      if (settled.has(thread.threadId)) {
        const parent = thread.parentThreadId === null ? undefined : byId.get(thread.parentThreadId);
        const root = thread.rootThreadId === null ? undefined : byId.get(thread.rootThreadId);
        if (
          (parent !== undefined && !parent.deleted && !settled.has(parent.threadId)) ||
          (root !== undefined && !root.deleted && !settled.has(root.threadId))
        ) {
          changed = settled.delete(thread.threadId) || changed;
        }
      } else if (!thread.deleted && thread.forkSourceThreadId !== null) {
        changed = settled.delete(thread.forkSourceThreadId) || changed;
      }
    }
  }

  const liveSessions = policy.liveProviderSessionIds ?? EMPTY_SET;
  const released = new Map<string, ReleasedSessionPlan>();
  const needed = new Set<string>();
  for (const { sessionId, threadId, providerSessionId } of references) {
    if (threadId === null || (providerSessionId != null && liveSessions.has(providerSessionId))) {
      needed.add(sessionId);
      continue;
    }
    const byDelete = purged.has(threadId);
    const bySettle = settled.has(threadId);
    if (!byDelete && !bySettle) {
      needed.add(sessionId);
      continue;
    }
    let plan = released.get(sessionId);
    if (plan === undefined) {
      plan = {
        needsDelete: false,
        needsSettle: false,
        settledThreadIds: [],
        providerSessionIds: [],
      };
      released.set(sessionId, plan);
    }
    if (byDelete) plan.needsDelete = true;
    if (bySettle) {
      plan.needsSettle = true;
      if (!plan.settledThreadIds.includes(threadId)) plan.settledThreadIds.push(threadId);
    }
    if (providerSessionId != null && !plan.providerSessionIds.includes(providerSessionId)) {
      plan.providerSessionIds.push(providerSessionId);
    }
  }
  for (const sessionId of needed) released.delete(sessionId);
  return released;
}

/**
 * The native sessions that no thread needs any more under `policy`: every thread that names one is
 * either deleted & purged (when enabled) or settled & idle past retention (when enabled), with no
 * live provider session, pending work, or protecting family member.
 */
export function releasedSessions(
  references: ReadonlyArray<SessionReference>,
  threads: ReadonlyArray<ReferencingThread>,
  policy: ReleasePolicy,
): ReadonlySet<string> {
  return new Set(planReleasedSessions(references, threads, policy).keys());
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
 * Builds the pass that removes the Antigravity session files of deleted and/or long-settled
 * threads from the profiles T3 keeps under `providers/antigravity`. Undefined while both settings
 * are effectively off. Each pass that ran leaves one line in the T3 home's logs.
 */
export const makePass = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* Settings.ServerSettingsService;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir, logsDir } = yield* ServerConfig.ServerConfig;

  const readMode = (passStartedAt: number) =>
    settings.getSettings.pipe(
      Effect.map((current) => {
        const onDelete = current.antigravitySessionFilesOnDelete === true;
        const settledDays =
          current.antigravitySessionFilesOnSettle === true
            ? settledHistoryRetentionDays(current)
            : null;
        return {
          deletedBeforeMs: onDelete ? passStartedAt - RELEASED_FOR_MS : null,
          settledBeforeMs: settledDays === null ? null : passStartedAt - settledDays * DAY_MS,
          usageDays: current.usageHistoryRetentionDays,
        };
      }),
    );

  // No json_valid guard: a row that cannot be read fails the pass, so its session stays.
  const readReferences = sql<SessionReference>`
    SELECT
      thread_id AS "threadId",
      provider_session_id AS "providerSessionId",
      json_extract(payload_json, '$.nativeThreadRef.nativeId') AS "sessionId"
    FROM orchestration_v2_projection_provider_threads
    WHERE json_extract(payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
    UNION ALL
    -- A recovery gives the provider thread a new session; the attempt keeps the one it ran in.
    SELECT
      thread_id AS "threadId",
      NULL AS "providerSessionId",
      json_extract(payload_json, '$.nativeThreadId') AS "sessionId"
    FROM orchestration_v2_projection_run_attempts
    WHERE json_extract(payload_json, '$.nativeThreadId') IS NOT NULL
  `.pipe(NodeSqliteClient.readOnly);

  const readThreads = (nowIso: string) =>
    sql<{
      readonly threadId: string;
      readonly title: string;
      readonly deleted: number;
      readonly deletedAt: string | null;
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
      readonly hasRuns: number;
      readonly hasPendingWork: number;
      readonly heldForLimitRecovery: number;
    }>`
      SELECT
        thread_id AS "threadId",
        title,
        deleted_at IS NOT NULL AS deleted,
        deleted_at AS "deletedAt",
        archived_at IS NOT NULL AS archived,
        CASE WHEN json_extract(payload_json, '$.settledOverride') = 'settled'
          THEN json_extract(payload_json, '$.settledAt') END AS "settledAt",
        updated_at AS "updatedAt",
        json_extract(payload_json, '$.pinnedAt') IS NOT NULL AS pinned,
        json_extract(payload_json, '$.snoozedUntil') IS NOT NULL AS snoozed,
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
          THEN json_extract(payload_json, '$.forkedFrom.threadId') END AS "forkSourceThreadId",
        EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs AS run
          WHERE run.thread_id = thread.thread_id
        ) AS "hasRuns",
        (
          EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_threads AS pt
            WHERE pt.thread_id = thread.thread_id
              AND json_array_length(pt.payload_json, '$.pendingBackgroundTasks') > 0
          )
          OR EXISTS (
            SELECT 1 FROM orchestration_v2_projection_subagents AS task
            WHERE task.thread_id = thread.thread_id
              AND task.status IN ('pending', 'running', 'waiting')
          )
        ) AS "hasPendingWork",
        COALESCE(
          json_extract(payload_json, '$.limitRecovery.autoResume') = 1
          OR (
            json_extract(payload_json, '$.limitRecovery.snooze') = 1
            AND json_extract(payload_json, '$.limitRecovery.resetAt') > ${nowIso}
          ),
          0
        ) AS "heldForLimitRecovery"
      FROM orchestration_v2_projection_threads AS thread
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) =>
        rows.map((row) => ({
          ...row,
          deleted: row.deleted === 1,
          archived: row.archived === 1,
          pinned: row.pinned === 1,
          snoozed: row.snoozed === 1,
          running: row.running === 1,
          subagent: row.subagent === 1,
          hasRuns: row.hasRuns === 1,
          hasPendingWork: row.hasPendingWork === 1,
          heldForLimitRecovery: row.heldForLimitRecovery === 1,
        })),
      ),
    );

  const readNativeSubagents = sql<NativeSubagentLink>`
    SELECT
      thread_id AS "parentThreadId",
      child_thread_id AS "childThreadId"
    FROM orchestration_v2_projection_subagents
    WHERE origin = 'provider_native'
  `.pipe(NodeSqliteClient.readOnly);

  /** Non-stopped sessions whose runtime is live or starting/running right now. */
  const readLiveSessions = Effect.gen(function* () {
    const rows = yield* sql<{
      readonly providerSessionId: string;
      readonly threadId: string | null;
      readonly status: string;
    }>`
      SELECT
        provider_session_id AS "providerSessionId",
        thread_id AS "threadId",
        status
      FROM orchestration_v2_projection_provider_sessions
      WHERE status <> 'stopped'
    `.pipe(NodeSqliteClient.readOnly);
    const providerSessionIds = new Set<string>();
    const threadIds = new Set<string>();
    for (const row of rows) {
      if (
        row.status === "starting" ||
        row.status === "running" ||
        (yield* providerSessions.isLive(ProviderSessionId.make(row.providerSessionId)))
      ) {
        providerSessionIds.add(row.providerSessionId);
        if (row.threadId !== null) threadIds.add(row.threadId);
      }
    }
    return { providerSessionIds, threadIds };
  });

  /**
   * Re-checks settled threads right before deleting their files, so a thread reopened, pinned,
   * snoozed, or given a run while the pass was deleting earlier sessions keeps its files.
   */
  const settledThreadsStillIdle = Effect.fnUntraced(function* (
    plan: ReleasedSessionPlan,
    settledBeforeMs: number,
    nowIso: string,
  ) {
    for (const providerSessionId of plan.providerSessionIds) {
      if (yield* providerSessions.isLive(ProviderSessionId.make(providerSessionId))) {
        return false;
      }
    }
    for (const threadId of plan.settledThreadIds) {
      const [row] = yield* sql<{
        readonly ok: number;
        readonly settledAt: string | null;
        readonly updatedAt: string;
      }>`
        SELECT
          (
            deleted_at IS NULL
            AND archived_at IS NULL
            AND title NOT LIKE 'Dauerthread: %'
            AND json_extract(payload_json, '$.settledOverride') = 'settled'
            AND json_extract(payload_json, '$.pinnedAt') IS NULL
            AND json_extract(payload_json, '$.snoozedUntil') IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs AS run
              WHERE run.thread_id = thread.thread_id
                AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
            )
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_provider_threads AS pt
              WHERE pt.thread_id = thread.thread_id
                AND json_array_length(pt.payload_json, '$.pendingBackgroundTasks') > 0
            )
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_subagents AS task
              WHERE task.thread_id = thread.thread_id
                AND task.status IN ('pending', 'running', 'waiting')
            )
            AND NOT COALESCE(
              json_extract(payload_json, '$.limitRecovery.autoResume') = 1
              OR (
                json_extract(payload_json, '$.limitRecovery.snooze') = 1
                AND json_extract(payload_json, '$.limitRecovery.resetAt') > ${nowIso}
              ),
              0
            )
          ) AS ok,
          json_extract(payload_json, '$.settledAt') AS "settledAt",
          updated_at AS "updatedAt"
        FROM orchestration_v2_projection_threads AS thread
        WHERE thread_id = ${threadId}
      `.pipe(NodeSqliteClient.readOnly);
      if (
        row === undefined ||
        row.ok !== 1 ||
        row.settledAt === null ||
        !(Date.parse(row.settledAt) < settledBeforeMs) ||
        !(Date.parse(row.updatedAt) < settledBeforeMs)
      ) {
        return false;
      }
      const openSessions = yield* sql<{
        readonly providerSessionId: string;
        readonly status: string;
      }>`
        SELECT provider_session_id AS "providerSessionId", status
        FROM orchestration_v2_projection_provider_sessions
        WHERE thread_id = ${threadId} AND status <> 'stopped'
      `.pipe(NodeSqliteClient.readOnly);
      for (const session of openSessions) {
        if (
          session.status === "starting" ||
          session.status === "running" ||
          (yield* providerSessions.isLive(ProviderSessionId.make(session.providerSessionId)))
        ) {
          return false;
        }
      }
    }
    return true;
  });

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

  const pass = Effect.fn("HistoryRetention.sessionFilesPass")(function* (
    passStartedAt: number,
    initialMode: {
      readonly deletedBeforeMs: number | null;
      readonly settledBeforeMs: number | null;
      readonly usageDays: number | "unlimited";
    },
  ) {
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
    const beforeMs = passStartedAt - RELEASED_FOR_MS;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(passStartedAt));
    const databaseBeforeMs =
      initialMode.usageDays === "unlimited"
        ? Number.NEGATIVE_INFINITY
        : passStartedAt -
          (Math.max(initialMode.usageDays, USAGE_VIEW_DAYS) + USAGE_READ_SLACK_DAYS) * DAY_MS;
    const references = yield* readReferences;
    const referenced = new Set(references.map((reference) => reference.sessionId));
    const live = yield* readLiveSessions;
    const released = planReleasedSessions(references, yield* readThreads(nowIso), {
      deletedBeforeMs: initialMode.deletedBeforeMs,
      settledBeforeMs: initialMode.settledBeforeMs,
      liveProviderSessionIds: live.providerSessionIds,
      liveThreadIds: live.threadIds,
      nativeSubagents: yield* readNativeSubagents,
    });
    for (const profile of yield* fs.readDirectory(profilesRoot)) {
      for (const sessionId of yield* sessionsOnDisk(profilesRoot, profile)) {
        if (!referenced.has(sessionId)) summary.unreferencedSessions += 1;
        const plan = released.get(sessionId);
        if (plan === undefined) continue;
        // Turning a setting off or raising the trim age stops a pass that is under way.
        const currentMode = yield* readMode(passStartedAt);
        if (currentMode.deletedBeforeMs === null && currentMode.settledBeforeMs === null) {
          return summary;
        }
        if (
          (plan.needsDelete && currentMode.deletedBeforeMs === null) ||
          (plan.needsSettle &&
            (currentMode.settledBeforeMs === null ||
              (initialMode.settledBeforeMs !== null &&
                currentMode.settledBeforeMs < initialMode.settledBeforeMs)))
        ) {
          continue;
        }
        if (
          plan.settledThreadIds.length > 0 &&
          !(yield* settledThreadsStillIdle(
            plan,
            currentMode.settledBeforeMs ?? initialMode.settledBeforeMs!,
            nowIso,
          ))
        ) {
          summary.recentSessions += 1;
          continue;
        }
        const removed = yield* removeSession(
          profilesRoot,
          profile,
          sessionId,
          beforeMs,
          databaseBeforeMs,
        ).pipe(
          // One session that cannot be removed must not keep the rest.
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not remove Antigravity session files", {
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
    const passStartedAt = yield* Clock.currentTimeMillis;
    const mode = yield* readMode(passStartedAt);
    if (mode.deletedBeforeMs === null && mode.settledBeforeMs === null) return undefined;
    const startedAt = yield* DateTime.now;
    const exit = yield* Effect.exit(pass(passStartedAt, mode));
    yield* appendPassLog({ fs, path, logsDir, file: PASS_LOG_FILE }, startedAt, exit);
    return yield* exit;
  });
});
