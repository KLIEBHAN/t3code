import { ProviderSessionId } from "@t3tools/contracts/baseSchemas";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { DELETED_THREAD_TITLE } from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  ANTIGRAVITY_CACHE_FILE_NAME,
  decodeAntigravityUsageCache,
  encodeAntigravityUsageCache,
  makeAntigravityUsageCache,
  readAntigravityUsage,
} from "../provider/Drivers/antigravityUsageReader.ts";
import * as Settings from "../serverSettings.ts";
import * as SessionFiles from "./sessionFiles.ts";

const NOW = DateTime.makeUnsafe("2026-12-17T12:00:00.000Z");
const ago = (duration: Parameters<typeof DateTime.subtract>[1]) => DateTime.subtract(NOW, duration);
const iso = (time: DateTime.Utc) => DateTime.formatIso(time);
const seconds = (time: DateTime.Utc) => DateTime.toEpochMillis(time) / 1000;
const session = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
const hexSession = (char: string) => `${char.repeat(8)}-1111-4111-8111-111111111111`;

const layerTest = (
  options: {
    readonly onDelete?: boolean;
    readonly onSettle?: boolean;
    readonly settledHistoryRetentionDays?: number | null;
    readonly usageHistoryRetentionDays?: number | "unlimited";
    readonly liveProviderSessionIds?: ReadonlySet<string>;
    readonly isLive?: (providerSessionId: string) => boolean;
    readonly onIsLive?: (providerSessionId: string) => Effect.Effect<boolean>;
  } = {},
) => {
  const liveIds = options.liveProviderSessionIds ?? new Set<string>();
  const providerSessions = Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {
    isLive: (providerSessionId: ProviderSessionId) =>
      options.onIsLive
        ? options.onIsLive(String(providerSessionId))
        : Effect.succeed(
            options.isLive
              ? options.isLive(String(providerSessionId))
              : liveIds.has(String(providerSessionId)),
          ),
  } as ProviderSessionManager.ProviderSessionManagerV2Shape);
  return Layer.mergeAll(
    SqlitePersistence.layerMemory,
    providerSessions,
    Settings.ServerSettingsService.layerTest({
      ...(options.onDelete === undefined
        ? {}
        : { antigravitySessionFilesOnDelete: options.onDelete }),
      ...(options.onSettle === undefined
        ? {}
        : { antigravitySessionFilesOnSettle: options.onSettle }),
      ...(options.settledHistoryRetentionDays === undefined
        ? {}
        : { settledHistoryRetentionDays: options.settledHistoryRetentionDays }),
      usageHistoryRetentionDays: options.usageHistoryRetentionDays ?? 92,
    }),
    ServerConfig.layerTest(process.cwd(), { prefix: "session-files-" }).pipe(
      Layer.provideMerge(NodeServices.layer),
    ),
  );
};

interface ThreadRowInput {
  readonly threadId: string;
  readonly title: string;
  readonly deletedAt?: DateTime.Utc | null;
  readonly archivedAt?: DateTime.Utc | null;
  readonly updatedAt?: DateTime.Utc;
  readonly payload?: Record<string, unknown>;
}

const writeThread = (input: ThreadRowInput) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, archived_at, deleted_at, payload_json
      )
      VALUES (
        ${input.threadId}, 'project', ${input.title}, 'antigravity', 'full-access', 'default',
        '2026-01-01T00:00:00.000Z',
        ${iso(input.updatedAt ?? ago({ days: 20 }))},
        ${input.archivedAt == null ? null : iso(input.archivedAt)},
        ${input.deletedAt == null ? null : iso(input.deletedAt)},
        ${JSON.stringify(input.payload ?? {})}
      )
    `,
  );

const settledPayload = (
  settledAt: DateTime.Utc,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  settledOverride: "settled",
  settledAt: iso(settledAt),
  ...extra,
});

/** The session the thread's provider thread has now, and those its earlier attempts ran in. */
const writeSessions = (
  threadId: string,
  current: string,
  earlier: ReadonlyArray<string> = [],
  options: {
    readonly providerSessionId?: string;
    readonly pendingBackgroundTasks?: ReadonlyArray<unknown>;
  } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const providerSessionId = options.providerSessionId ?? null;
    yield* sql`
      INSERT INTO orchestration_v2_projection_provider_threads (
        provider_thread_id, thread_id, provider, provider_session_id, status, updated_at,
        payload_json
      )
      VALUES (
        ${`provider-thread:${threadId}`}, ${threadId}, 'antigravity', ${providerSessionId}, 'idle',
        '2026-01-01T00:00:00.000Z',
        ${JSON.stringify({
          nativeThreadRef: { nativeId: current },
          ...(options.pendingBackgroundTasks === undefined
            ? {}
            : { pendingBackgroundTasks: options.pendingBackgroundTasks }),
        })}
      )
    `;
    for (const [index, nativeThreadId] of earlier.entries()) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_run_attempts (
          attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
          provider_thread_id, status, payload_json
        )
        VALUES (
          ${`attempt:${threadId}:${index}`}, ${threadId}, ${`run:${threadId}`}, ${index + 1},
          'node', 'antigravity', ${`provider-thread:${threadId}`}, 'completed',
          ${JSON.stringify({ nativeThreadId })}
        )
      `;
    }
  });

const writeProviderSession = (providerSessionId: string, threadId: string | null, status: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_projection_provider_sessions (
        provider_session_id, thread_id, provider, status, updated_at, payload_json
      )
      VALUES (
        ${providerSessionId}, ${threadId}, 'antigravity', ${status},
        '2026-01-01T00:00:00.000Z', '{}'
      )
    `,
  );

/** One profile with the files Antigravity keeps for each session, last written at `writtenAt`. */
const writeProfile = Effect.fnUntraced(function* (
  sessionIds: ReadonlyArray<string>,
  writtenAt = ago({ days: 100 }),
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const acp = path.join(stateDir, "providers", "antigravity", "profile", "antigravity-acp");
  const filesOf = (sessionId: string) => [
    path.join(acp, "conversations", `${sessionId}.db`),
    path.join(acp, "conversations", `${sessionId}.db-wal`),
    path.join(acp, "annotations", `${sessionId}.pbtxt`),
    path.join(acp, "brain", sessionId, ".system_generated", "logs", "transcript.jsonl"),
  ];
  const written = seconds(writtenAt);
  for (const file of sessionIds.flatMap(filesOf)) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "0123456789");
    yield* fs.utimes(file, written, written);
  }
  for (const sessionId of sessionIds) {
    for (const folder of [[], [".system_generated"], [".system_generated", "logs"]]) {
      yield* fs.utimes(path.join(acp, "brain", sessionId, ...folder), written, written);
    }
  }
  const token = path.join(acp, "antigravity-oauth-token");
  yield* fs.writeFileString(token, "secret");
  const left = Effect.fnUntraced(function* (sessionId: string) {
    let count = 0;
    for (const file of filesOf(sessionId)) if (yield* fs.exists(file)) count += 1;
    return count;
  });
  return { acp, token, left };
});

const baseThread = (
  threadId: string,
  overrides: Partial<SessionFiles.ReferencingThread> = {},
): SessionFiles.ReferencingThread => ({
  threadId,
  title: "Fix the build",
  deleted: false,
  deletedAt: null,
  archived: false,
  settledAt: null,
  updatedAt: "2026-11-20T12:00:00.000Z",
  pinned: false,
  snoozed: false,
  running: false,
  subagent: false,
  parentThreadId: null,
  rootThreadId: null,
  forkSourceThreadId: null,
  hasRuns: false,
  hasPendingWork: false,
  heldForLimitRecovery: false,
  ...overrides,
});

it("releases a session only once every thread that names it is deleted and purged", () => {
  const purged = {
    deleted: true,
    title: DELETED_THREAD_TITLE,
    deletedAt: "2026-12-10T12:00:00.000Z",
  };
  const threads = [
    baseThread("gone", purged),
    baseThread("gone-too", { ...purged, deletedAt: "2026-12-11T12:00:00.000Z" }),
    // A living run fork still shows it, so upstream's purge has left it alone.
    baseThread("shown", { ...purged, title: "Fix the build" }),
    // The user gave it the placeholder title; its runs show that the purge has not come.
    baseThread("renamed", { ...purged, hasRuns: true }),
    baseThread("worker", purged),
    baseThread("just-gone", { ...purged, deletedAt: "2026-12-17T11:00:00.000Z" }),
    baseThread("living"),
  ];
  const released = SessionFiles.releasedSessions(
    [
      { sessionId: "current", threadId: "gone" },
      { sessionId: "earlier", threadId: "gone" },
      { sessionId: "both-gone", threadId: "gone" },
      { sessionId: "both-gone", threadId: "gone-too" },
      { sessionId: "shown", threadId: "shown" },
      { sessionId: "renamed", threadId: "renamed" },
      { sessionId: "worker", threadId: "worker" },
      { sessionId: "just-gone", threadId: "just-gone" },
      { sessionId: "living", threadId: "living" },
      { sessionId: "shared", threadId: "gone" },
      { sessionId: "shared", threadId: "living" },
      { sessionId: "ownerless", threadId: "gone" },
      { sessionId: "ownerless", threadId: null },
      { sessionId: "unknown-thread", threadId: "gone" },
      { sessionId: "unknown-thread", threadId: "missing" },
    ],
    threads,
    {
      deletedBeforeMs: DateTime.toEpochMillis(ago({ days: 1 })),
      settledBeforeMs: null,
      nativeSubagents: [{ parentThreadId: "living", childThreadId: "worker" }],
    },
  );
  assert.deepEqual([...released].sort(), ["both-gone", "current", "earlier"]);
});

it("releases settled threads only past retention and protects live, family, and native child edges", () => {
  const old = { settledAt: "2026-11-20T12:00:00.000Z", updatedAt: "2026-11-20T12:00:00.000Z" };
  const threads = [
    baseThread("old-settled", old),
    baseThread("recent-settled", {
      settledAt: "2026-12-10T12:00:00.000Z",
      updatedAt: "2026-12-10T12:00:00.000Z",
    }),
    baseThread("auto-settled-today", {
      settledAt: "2026-11-20T12:00:00.000Z",
      updatedAt: "2026-12-16T12:00:00.000Z",
    }),
    baseThread("standing", { ...old, title: "Dauerthread: Ops" }),
    baseThread("pinned", { ...old, pinned: true }),
    baseThread("snoozed", { ...old, snoozed: true }),
    baseThread("archived", { ...old, archived: true }),
    baseThread("pending-work", { ...old, hasPendingWork: true }),
    baseThread("limit-held", { ...old, heldForLimitRecovery: true }),
    baseThread("live-thread", old),
    baseThread("live-session-ref", old),
    baseThread("fork-source", old),
    baseThread("live-fork", { forkSourceThreadId: "fork-source" }),
    baseThread("parent-with-pinned-child", old),
    baseThread("pinned-native-child", {
      ...old,
      pinned: true,
      parentThreadId: "parent-with-pinned-child",
    }),
    baseThread("settled-parent", old),
    baseThread("settled-native-child", { ...old, parentThreadId: "settled-parent" }),
    baseThread("settled-parent-with-purged-child", old),
    baseThread("purged-native-child", {
      deleted: true,
      title: DELETED_THREAD_TITLE,
      deletedAt: "2026-12-10T12:00:00.000Z",
      parentThreadId: "settled-parent-with-purged-child",
    }),
  ];
  const released = SessionFiles.releasedSessions(
    threads.map((thread) => ({
      sessionId: thread.threadId,
      threadId: thread.threadId,
      providerSessionId: thread.threadId === "live-session-ref" ? "provider-session:live" : null,
    })),
    threads,
    {
      deletedBeforeMs: DateTime.toEpochMillis(ago({ days: 1 })),
      settledBeforeMs: DateTime.toEpochMillis(ago({ days: 14 })),
      liveProviderSessionIds: new Set(["provider-session:live"]),
      liveThreadIds: new Set(["live-thread"]),
      nativeSubagents: [
        { parentThreadId: "parent-with-pinned-child", childThreadId: "pinned-native-child" },
        { parentThreadId: "settled-parent", childThreadId: "settled-native-child" },
        {
          parentThreadId: "settled-parent-with-purged-child",
          childThreadId: "purged-native-child",
        },
      ],
    },
  );
  // A purged native child stays while its parent still exists; its settled parent still frees its own session.
  assert.deepEqual([...released].sort(), [
    "old-settled",
    "settled-native-child",
    "settled-parent",
    "settled-parent-with-purged-child",
  ]);
});

it("lets a settled parent release when its deleted native subagent only awaits idle purge", () => {
  const old = { settledAt: "2026-11-20T12:00:00.000Z", updatedAt: "2026-11-20T12:00:00.000Z" };
  const deletedOld = {
    deleted: true,
    title: "Original subagent title",
    deletedAt: "2026-12-10T12:00:00.000Z",
  };
  const threads = [
    baseThread("parent-idle-child", old),
    baseThread("child-idle-deleted", { ...deletedOld, parentThreadId: "parent-idle-child" }),
    baseThread("parent-recent-child", old),
    baseThread("child-recent-deleted", {
      ...deletedOld,
      deletedAt: "2026-12-17T06:00:00.000Z",
      parentThreadId: "parent-recent-child",
    }),
    baseThread("parent-child-with-runs", old),
    baseThread("child-with-runs", {
      ...deletedOld,
      hasRuns: true,
      parentThreadId: "parent-child-with-runs",
    }),
    baseThread("parent-child-forked", old),
    baseThread("child-forked", { ...deletedOld, parentThreadId: "parent-child-forked" }),
    baseThread("deleted-mid-fork", { ...deletedOld, forkSourceThreadId: "child-forked" }),
    baseThread("live-chain-fork", { forkSourceThreadId: "deleted-mid-fork" }),
    baseThread("parent-child-pending", old),
    baseThread("child-pending", {
      ...deletedOld,
      hasPendingWork: true,
      parentThreadId: "parent-child-pending",
    }),
    baseThread("parent-child-live", old),
    baseThread("child-live", { ...deletedOld, parentThreadId: "parent-child-live" }),
  ];
  const released = SessionFiles.releasedSessions(
    threads.map((thread) => ({ sessionId: thread.threadId, threadId: thread.threadId })),
    threads,
    {
      deletedBeforeMs: null,
      settledBeforeMs: DateTime.toEpochMillis(ago({ days: 14 })),
      quietBeforeMs: DateTime.toEpochMillis(ago({ days: 1 })),
      liveThreadIds: new Set(["child-live"]),
      nativeSubagents: [
        { parentThreadId: "parent-idle-child", childThreadId: "child-idle-deleted" },
        { parentThreadId: "parent-recent-child", childThreadId: "child-recent-deleted" },
        { parentThreadId: "parent-child-with-runs", childThreadId: "child-with-runs" },
        { parentThreadId: "parent-child-forked", childThreadId: "child-forked" },
        { parentThreadId: "parent-child-pending", childThreadId: "child-pending" },
        { parentThreadId: "parent-child-live", childThreadId: "child-live" },
      ],
    },
  );
  assert.deepEqual([...released], ["parent-idle-child"]);
});

it.effect("removes the session files of deleted threads and nothing else", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    const sql = yield* SqlClient.SqlClient;
    const [current, earlier, living, shared, recent, mailbox, renamed, worker, unreferenced] = [
      1, 2, 3, 4, 5, 6, 7, 8, 9,
    ].map(session) as [string, string, string, string, string, string, string, string, string];
    const linked = session(0);
    const counted = hexSession("a");
    yield* writeThread({
      threadId: "gone",
      title: DELETED_THREAD_TITLE,
      deletedAt: ago({ days: 3 }),
    });
    yield* writeThread({
      threadId: "renamed",
      title: DELETED_THREAD_TITLE,
      deletedAt: ago({ days: 3 }),
    });
    yield* writeThread({
      threadId: "worker",
      title: DELETED_THREAD_TITLE,
      deletedAt: ago({ days: 3 }),
    });
    yield* writeThread({ threadId: "living", title: "Fix the build" });
    yield* writeSessions("gone", current, [earlier, shared, recent, mailbox, linked, counted]);
    yield* writeSessions("renamed", renamed);
    yield* writeSessions("worker", worker);
    yield* writeSessions("living", living, [shared]);
    // The user's own title: the purge has not come, so the thread's run is still there.
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES
        ('run:renamed', 'renamed', 1, 'antigravity', 'completed', '2026-01-01T00:00:00.000Z', '{}')
    `;
    // The living thread's agent started this one itself and resumes it with its own session.
    yield* sql`
      INSERT INTO orchestration_v2_projection_subagents (
        subagent_id, thread_id, parent_node_id, provider, child_thread_id, origin, status,
        updated_at, payload_json
      )
      VALUES (
        'subagent:worker', 'living', 'node', 'antigravity', 'worker', 'provider_native',
        'completed', '2026-01-01T00:00:00.000Z', '{}'
      )
    `;
    const kept = [living, shared, recent, mailbox, renamed, worker, unreferenced];
    const profile = yield* writeProfile([current, earlier, ...kept]);
    // Last written three days ago: the usage views still count what its database holds.
    yield* writeProfile([counted], ago({ days: 3 }));
    // The agent wrote to this session an hour ago.
    yield* fs.utimes(
      path.join(profile.acp, "conversations", `${recent}.db-wal`),
      seconds(NOW),
      seconds(ago({ hours: 1 })),
    );
    // A parent left its subagent a message, which changes no folder or file above it.
    yield* fs.utimes(
      path.join(profile.acp, "brain", mailbox, ".system_generated", "logs", "transcript.jsonl"),
      seconds(NOW),
      seconds(ago({ hours: 1 })),
    );
    // A linked folder must not lead the pass out of the profile: the session is found through
    // its brain folder, and its database sits behind a link.
    const outside = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(path.join(outside, `${linked}.db`), "outside");
    yield* fs.utimes(
      path.join(outside, `${linked}.db`),
      seconds(ago({ days: 3 })),
      seconds(ago({ days: 3 })),
    );
    const linkedAcp = path.join(profile.acp, "..", "..", "linked", "antigravity-acp");
    yield* fs.makeDirectory(path.join(linkedAcp, "brain", linked), { recursive: true });
    yield* fs.utimes(
      path.join(linkedAcp, "brain", linked),
      seconds(ago({ days: 3 })),
      seconds(ago({ days: 3 })),
    );
    yield* fs.symlink(outside, path.join(linkedAcp, "conversations"));

    const pass = yield* SessionFiles.makePass;
    const summary = yield* pass;

    assert.deepEqual(summary, {
      // Two whole sessions, the empty brain folder of the linked one, and all of the counted
      // one but its database.
      sessions: 4,
      // Four files of ten bytes for each whole session, two for the counted one.
      bytes: 100,
      usageSessions: 1,
      recentSessions: 2,
      failedSessions: 0,
      unreferencedSessions: 1,
    });
    assert.deepEqual(yield* Effect.forEach([current, earlier], profile.left), [0, 0]);
    assert.equal(yield* profile.left(counted), 2);
    assert.isTrue(yield* fs.exists(path.join(profile.acp, "conversations", `${counted}.db`)));
    assert.isFalse(yield* fs.exists(path.join(profile.acp, "brain", counted)));
    assert.deepEqual(
      yield* Effect.forEach(kept, profile.left),
      kept.map(() => 4),
    );
    assert.isFalse(yield* fs.exists(path.join(profile.acp, "brain", current)));
    assert.isFalse(yield* fs.exists(path.join(linkedAcp, "brain", linked)));
    assert.equal(yield* fs.readFileString(path.join(outside, `${linked}.db`)), "outside");
    assert.equal(yield* fs.readFileString(profile.token), "secret");
    const { logsDir } = yield* ServerConfig.ServerConfig;
    const line: unknown = JSON.parse(
      yield* fs.readFileString(path.join(logsDir, "antigravity-session-files.ndjson")),
    );
    assert.deepInclude(line, { sessions: 4, bytes: 100, unreferencedSessions: 1 });

    assert.deepInclude(yield* pass, { sessions: 0, usageSessions: 1, recentSessions: 2 });
  }).pipe(Effect.provide(layerTest({ onDelete: true }))),
);

it.effect(
  "removes settled threads past the trim age while protecting live, recent, and held ones",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
      const sql = yield* SqlClient.SqlClient;
      const oldBrainOnly = session(1);
      const oldWhole = session(2);
      const idleReady = session(3);
      const liveReady = session(4);
      const startingDb = session(5);
      const bgTasks = session(6);
      const limitHeld = session(7);
      const recentSettled = session(8);
      const standing = session(9);
      const pendingSubagent = hexSession("c");
      const boundLiveError = hexSession("d");
      const scheduled = hexSession("e");
      const deletedOnly = hexSession("b");

      yield* writeThread({
        threadId: "old-brain-only",
        title: "Settled 20d",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 })),
      });
      yield* writeThread({
        threadId: "old-whole",
        title: "Settled 100d",
        updatedAt: ago({ days: 100 }),
        payload: settledPayload(ago({ days: 100 })),
      });
      yield* writeThread({
        threadId: "idle-ready",
        title: "Ready row but runtime gone",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 })),
      });
      yield* writeThread({
        threadId: "live-ready",
        title: "Ready row with live runtime",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 })),
      });
      yield* writeThread({
        threadId: "starting-db",
        title: "Starting session in DB",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 })),
      });
      yield* writeThread({
        threadId: "bg-tasks",
        title: "Pending background tasks",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 })),
      });
      yield* writeThread({
        threadId: "limit-held",
        title: "Limit recovery autoResume",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 }), { limitRecovery: { autoResume: true } }),
      });
      yield* writeThread({
        threadId: "recent-settled",
        title: "Settled 5d",
        updatedAt: ago({ days: 5 }),
        payload: settledPayload(ago({ days: 5 })),
      });
      yield* writeThread({
        threadId: "standing",
        title: "Dauerthread: Ops",
        updatedAt: ago({ days: 30 }),
        payload: settledPayload(ago({ days: 30 })),
      });
      yield* writeThread({
        threadId: "pending-subagent",
        title: "Settled with running subagent",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 })),
      });
      yield* writeThread({
        threadId: "bound-live-error",
        title: "Error session bound via bindings table",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 })),
      });
      yield* writeThread({
        threadId: "scheduled",
        title: "Settled with enabled scheduled task",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 })),
      });
      yield* writeThread({
        threadId: "deleted-only",
        title: DELETED_THREAD_TITLE,
        deletedAt: ago({ days: 3 }),
      });

      yield* writeSessions("old-brain-only", oldBrainOnly);
      yield* writeSessions("old-whole", oldWhole);
      yield* writeSessions("idle-ready", idleReady, [], { providerSessionId: "ps:idle-ready" });
      yield* writeSessions("live-ready", liveReady, [], { providerSessionId: "ps:live-ready" });
      yield* writeSessions("starting-db", startingDb, [], { providerSessionId: "ps:starting" });
      yield* writeSessions("bg-tasks", bgTasks, [], {
        pendingBackgroundTasks: [{ id: "task-1" }],
      });
      yield* writeSessions("limit-held", limitHeld);
      yield* writeSessions("recent-settled", recentSettled);
      yield* writeSessions("standing", standing);
      yield* writeSessions("pending-subagent", pendingSubagent);
      yield* writeSessions("bound-live-error", boundLiveError);
      yield* writeSessions("scheduled", scheduled);
      yield* writeSessions("deleted-only", deletedOnly);

      yield* writeProviderSession("ps:idle-ready", "idle-ready", "ready");
      yield* writeProviderSession("ps:live-ready", "live-ready", "ready");
      yield* writeProviderSession("ps:starting", "starting-db", "starting");
      yield* writeProviderSession("ps:bound-error", null, "error");
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_session_bindings (
          provider_session_id, thread_id
        )
        VALUES ('ps:bound-error', 'bound-live-error')
      `;
      // Unfinished subagent task also protects a settled parent.
      yield* sql`
        INSERT INTO orchestration_v2_projection_subagents (
          subagent_id, thread_id, parent_node_id, provider, child_thread_id, origin, status,
          updated_at, payload_json
        )
        VALUES (
          'sub:active', 'pending-subagent', 'node', 'antigravity', null, 'app_owned', 'running',
          '2026-01-01T00:00:00.000Z', '{}'
        )
      `;
      yield* sql`
        INSERT INTO scheduled_tasks (
          task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
          workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
          created_by, creation_source, created_at, updated_at, last_run_status, run_count
        )
        VALUES (
          'task:monthly', 'Monthly check', 'check', 1, '{}', 'project', 'scheduled',
          '{}', '{}', 'full-access', 'default', 'user', 'user',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'never', 0
        )
      `;

      const profile = yield* writeProfile(
        [
          oldWhole,
          liveReady,
          startingDb,
          bgTasks,
          limitHeld,
          recentSettled,
          standing,
          pendingSubagent,
          boundLiveError,
          scheduled,
          deletedOnly,
        ],
        ago({ days: 100 }),
      );
      yield* writeProfile([oldBrainOnly, idleReady], ago({ days: 20 }));

      const summary = yield* yield* SessionFiles.makePass;

      assert.deepEqual(summary, {
        sessions: 3,
        bytes: 80,
        usageSessions: 2,
        recentSessions: 0,
        failedSessions: 0,
        unreferencedSessions: 0,
      });
      assert.equal(yield* profile.left(oldWhole), 0);
      assert.equal(yield* profile.left(oldBrainOnly), 2);
      assert.equal(yield* profile.left(idleReady), 2);
      assert.isFalse(yield* fs.exists(path.join(profile.acp, "brain", oldBrainOnly)));
      assert.isTrue(
        yield* fs.exists(path.join(profile.acp, "conversations", `${oldBrainOnly}.db`)),
      );
      for (const kept of [
        liveReady,
        startingDb,
        bgTasks,
        limitHeld,
        recentSettled,
        standing,
        pendingSubagent,
        boundLiveError,
        scheduled,
        deletedOnly,
      ]) {
        assert.equal(yield* profile.left(kept), 4);
      }
    }).pipe(
      Effect.provide(
        layerTest({
          onDelete: false,
          onSettle: true,
          settledHistoryRetentionDays: 14,
          liveProviderSessionIds: new Set(["ps:live-ready", "ps:bound-error"]),
        }),
      ),
    ),
);

it.effect("does not run settled cleanup when history trim retention is set to Never", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    yield* writeThread({
      threadId: "old",
      title: "Settled 30d",
      updatedAt: ago({ days: 30 }),
      payload: settledPayload(ago({ days: 30 })),
    });
    yield* writeSessions("old", session(1));
    const profile = yield* writeProfile([session(1)]);

    assert.isUndefined(yield* yield* SessionFiles.makePass);
    assert.equal(yield* profile.left(session(1)), 4);
  }).pipe(
    Effect.provide(
      layerTest({
        onDelete: false,
        onSettle: true,
        settledHistoryRetentionDays: null,
      }),
    ),
  ),
);

it.effect("keeps every session database while the usage history is kept without limit", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    yield* writeThread({
      threadId: "gone",
      title: DELETED_THREAD_TITLE,
      deletedAt: ago({ days: 3 }),
    });
    yield* writeSessions("gone", session(1));
    const profile = yield* writeProfile([session(1)]);

    const summary = yield* yield* SessionFiles.makePass;

    assert.deepInclude(summary, { sessions: 1, bytes: 20, usageSessions: 1 });
    assert.equal(yield* profile.left(session(1)), 2);
  }).pipe(Effect.provide(layerTest({ onDelete: true, usageHistoryRetentionDays: "unlimited" }))),
);

it.effect(
  "removes a session shared between a deleted thread and a settled thread when both switches are on",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
      const shared = session(1);
      yield* writeThread({
        threadId: "gone",
        title: DELETED_THREAD_TITLE,
        deletedAt: ago({ days: 3 }),
      });
      yield* writeThread({
        threadId: "old",
        title: "Settled 20d",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 })),
      });
      yield* writeSessions("gone", shared);
      yield* writeSessions("old", shared);
      const profile = yield* writeProfile([shared], ago({ days: 100 }));

      const summary = yield* yield* SessionFiles.makePass;

      assert.deepInclude(summary, { sessions: 1, bytes: 40, usageSessions: 0 });
      assert.equal(yield* profile.left(shared), 0);
    }).pipe(
      Effect.provide(
        layerTest({
          onDelete: true,
          onSettle: true,
          settledHistoryRetentionDays: 14,
        }),
      ),
    ),
);

it.effect("skips a settled session whose runtime becomes live before removal", () => {
  let checks = 0;
  return Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    const reopened = session(1);
    yield* writeThread({
      threadId: "reopened",
      title: "Settled 20d",
      updatedAt: ago({ days: 20 }),
      payload: settledPayload(ago({ days: 20 })),
    });
    yield* writeSessions("reopened", reopened, [], { providerSessionId: "ps:reopened" });
    yield* writeProviderSession("ps:reopened", "reopened", "ready");
    const profile = yield* writeProfile([reopened], ago({ days: 100 }));

    const summary = yield* yield* SessionFiles.makePass;

    assert.deepInclude(summary, { sessions: 0, recentSessions: 0 });
    assert.equal(yield* profile.left(reopened), 4);
  }).pipe(
    Effect.provide(
      layerTest({
        onDelete: false,
        onSettle: true,
        settledHistoryRetentionDays: 14,
        isLive: () => {
          checks += 1;
          return checks > 1;
        },
      }),
    ),
  );
});

it.effect(
  "re-plans the family right before removal when a parent is pinned or a run fork appears mid-pass",
  () => {
    let probeCount = 0;
    let mutateMidPass: (() => Effect.Effect<void>) | undefined;
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
      const sql = yield* SqlClient.SqlClient;
      const childSession = session(1);
      const forkedSourceSession = session(2);

      // Family 1: parent pinned mid-pass must protect its settled child.
      yield* writeThread({
        threadId: "root-1",
        title: "Parent",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 }), {
          lineage: { parentThreadId: null, rootThreadId: "root-1", relationshipToParent: null },
        }),
      });
      yield* writeThread({
        threadId: "child-1",
        title: "Child",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 }), {
          lineage: {
            parentThreadId: "root-1",
            rootThreadId: "root-1",
            relationshipToParent: "subagent",
          },
        }),
      });
      // Family 2: a new run fork created mid-pass must protect its settled source.
      yield* writeThread({
        threadId: "source-2",
        title: "Fork source",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 }), {
          lineage: { parentThreadId: null, rootThreadId: "source-2", relationshipToParent: null },
        }),
      });

      yield* writeSessions("child-1", childSession, [], { providerSessionId: "ps:child-1" });
      yield* writeSessions("source-2", forkedSourceSession, [], {
        providerSessionId: "ps:source-2",
      });
      yield* writeProviderSession("ps:child-1", "child-1", "ready");
      yield* writeProviderSession("ps:source-2", "source-2", "ready");

      const profile = yield* writeProfile([childSession, forkedSourceSession], ago({ days: 100 }));

      mutateMidPass = () =>
        Effect.gen(function* () {
          yield* sql`
            UPDATE orchestration_v2_projection_threads
            SET payload_json = json_set(payload_json, '$.pinnedAt', ${iso(NOW)}),
                updated_at = ${iso(NOW)}
            WHERE thread_id = 'root-1'
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              created_at, updated_at, archived_at, deleted_at, payload_json
            )
            VALUES (
              'fork-2', 'project', 'Live fork', 'antigravity', 'full-access', 'default',
              '2026-01-01T00:00:00.000Z', ${iso(NOW)}, null, null,
              ${JSON.stringify({
                lineage: {
                  parentThreadId: "source-2",
                  rootThreadId: "source-2",
                  relationshipToParent: "fork",
                },
                forkedFrom: { type: "run", threadId: "source-2" },
              })}
            )
          `;
        }).pipe(Effect.ignore);

      const summary = yield* yield* SessionFiles.makePass;

      assert.deepInclude(summary, { sessions: 0, recentSessions: 0 });
      assert.equal(yield* profile.left(childSession), 4);
      assert.equal(yield* profile.left(forkedSourceSession), 4);
    }).pipe(
      Effect.provide(
        layerTest({
          onDelete: false,
          onSettle: true,
          settledHistoryRetentionDays: 14,
          onIsLive: () => {
            probeCount += 1;
            // First 2 probes belong to the initial snapshot; trigger mid-pass edits on probe 3.
            if (probeCount === 3 && mutateMidPass !== undefined) {
              const run = mutateMidPass;
              mutateMidPass = undefined;
              return run().pipe(Effect.as(false));
            }
            return Effect.succeed(false);
          },
        }),
      ),
    );
  },
);

it.effect("skips settled sessions when the trim age is raised mid-pass", () => {
  let probeCount = 0;
  let raiseAge: (() => Effect.Effect<void>) | undefined;
  return Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    const settingsService = yield* Settings.ServerSettingsService;
    const aged = session(1);
    yield* writeThread({
      threadId: "aged",
      title: "Settled 20d",
      updatedAt: ago({ days: 20 }),
      payload: settledPayload(ago({ days: 20 })),
    });
    yield* writeSessions("aged", aged, [], { providerSessionId: "ps:aged" });
    yield* writeProviderSession("ps:aged", "aged", "ready");
    const profile = yield* writeProfile([aged], ago({ days: 100 }));
    raiseAge = () =>
      settingsService.updateSettings({ settledHistoryRetentionDays: 30 }).pipe(Effect.ignore);

    const summary = yield* yield* SessionFiles.makePass;

    assert.deepInclude(summary, { sessions: 0, recentSessions: 0 });
    assert.equal(yield* profile.left(aged), 4);
  }).pipe(
    Effect.provide(
      layerTest({
        onDelete: false,
        onSettle: true,
        settledHistoryRetentionDays: 14,
        onIsLive: () => {
          probeCount += 1;
          // Probe 1 runs during the initial snapshot, so the age rises before confirmBeforeRemove.
          if (probeCount === 1 && raiseAge !== undefined) {
            const run = raiseAge;
            raiseAge = undefined;
            return run().pipe(Effect.as(false));
          }
          return Effect.succeed(false);
        },
      }),
    ),
  );
});

it.effect(
  "removes a settled parent's brain even when its deleted native subagent stays idle and unpurged",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
      const sql = yield* SqlClient.SqlClient;
      const parentSession = session(1);
      const childSession = session(2);

      yield* writeThread({
        threadId: "parent-idle",
        title: "Settled parent",
        updatedAt: ago({ days: 20 }),
        payload: settledPayload(ago({ days: 20 }), {
          lineage: {
            parentThreadId: null,
            rootThreadId: "parent-idle",
            relationshipToParent: null,
          },
        }),
      });
      // Deleted >24h ago with no runs, but upstream's purge skips it while its native row is `idle`.
      yield* writeThread({
        threadId: "child-idle",
        title: "Original subagent title",
        deletedAt: ago({ days: 3 }),
        updatedAt: ago({ days: 3 }),
        payload: {
          lineage: {
            parentThreadId: "parent-idle",
            rootThreadId: "parent-idle",
            relationshipToParent: "subagent",
          },
        },
      });
      yield* writeSessions("parent-idle", parentSession);
      yield* writeSessions("child-idle", childSession);
      yield* sql`
        INSERT INTO orchestration_v2_projection_subagents (
          subagent_id, thread_id, parent_node_id, provider, child_thread_id, origin, status,
          updated_at, payload_json
        )
        VALUES (
          'sub:idle-native', 'parent-idle', 'node', 'antigravity', 'child-idle',
          'provider_native', 'idle', '2026-11-20T12:00:00.000Z', '{}'
        )
      `;

      const profile = yield* writeProfile([parentSession, childSession], ago({ days: 20 }));

      const summary = yield* yield* SessionFiles.makePass;

      assert.deepInclude(summary, { sessions: 1, bytes: 20, usageSessions: 1, failedSessions: 0 });
      assert.equal(yield* profile.left(parentSession), 2);
      assert.isFalse(yield* fs.exists(path.join(profile.acp, "brain", parentSession)));
      assert.isTrue(
        yield* fs.exists(path.join(profile.acp, "conversations", `${parentSession}.db`)),
      );
      assert.equal(yield* profile.left(childSession), 4);
    }).pipe(
      Effect.provide(
        layerTest({
          onDelete: false,
          onSettle: true,
          settledHistoryRetentionDays: 14,
        }),
      ),
    ),
);

it.effect("leaves every session file while both settings are off", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    yield* writeThread({
      threadId: "gone",
      title: DELETED_THREAD_TITLE,
      deletedAt: ago({ days: 3 }),
    });
    yield* writeSessions("gone", session(1));
    const profile = yield* writeProfile([session(1)]);

    assert.isUndefined(yield* yield* SessionFiles.makePass);

    assert.equal(yield* profile.left(session(1)), 4);
  }).pipe(Effect.provide(layerTest({ onDelete: false, onSettle: false }))),
);

const varint = (value: number): ReadonlyArray<number> =>
  value < 128 ? [value] : [(value % 128) + 128, ...varint(Math.floor(value / 128))];
/** A protobuf field: a number, or bytes behind their length. */
const field = (number: number, value: number | ReadonlyArray<number>): ReadonlyArray<number> =>
  typeof value === "number"
    ? [...varint(number * 8), ...varint(value)]
    : [...varint(number * 8 + 2), ...varint(value.length), ...value];
const text = (value: string) => [...Buffer.from(value)];

/** A session database in which upstream's reader finds one request. */
const writeUsageDatabase = (filename: string, sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* SqlClient.SqlClient;
    const usage = [...field(2, 100), ...field(3, 40), ...field(11, text(sessionId))];
    const generation = field(1, [
      ...field(4, usage),
      ...field(19, text("Gemini 3 Pro")),
      ...field(9, field(4, field(1, DateTime.toEpochMillis(ago({ days: 3 })) / 1000))),
    ]);
    yield* db`CREATE TABLE gen_metadata (idx INTEGER, data BLOB)`;
    yield* db`CREATE TABLE steps (idx INTEGER, metadata BLOB)`;
    yield* db`INSERT INTO gen_metadata VALUES (0, ${new Uint8Array(generation)})`;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })), Effect.scoped);

it.effect("removes a recent database once its usage is saved, which the history still counts", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const [saved, continued] = [session(1), session(2)];
    yield* writeThread({
      threadId: "gone",
      title: DELETED_THREAD_TITLE,
      deletedAt: ago({ days: 3 }),
    });
    yield* writeSessions("gone", saved, [continued]);
    const { acp } = yield* writeProfile([saved, continued], ago({ days: 3 }));
    const conversations = yield* fs.realPath(path.join(acp, "conversations"));
    const file = (sessionId: string, suffix: string) =>
      path.join(conversations, `${sessionId}${suffix}`);
    const touch = (target: string, time: DateTime.Utc) =>
      fs.utimes(target, seconds(time), seconds(time));
    for (const sessionId of [saved, continued]) {
      yield* fs.remove(file(sessionId, ".db"));
      yield* fs.remove(file(sessionId, ".db-wal"));
      yield* writeUsageDatabase(file(sessionId, ".db"), sessionId);
      yield* touch(file(sessionId, ".db"), ago({ days: 3 }));
    }
    const cache = makeAntigravityUsageCache();
    const scanned = yield* readAntigravityUsage([conversations], 0, cache);
    assert.lengthOf(
      scanned.files.flatMap((entry) => entry.records),
      2,
    );
    const contents = encodeAntigravityUsageCache(cache);
    yield* fs.writeFileString(path.join(stateDir, ANTIGRAVITY_CACHE_FILE_NAME), contents);
    // The scan itself touches these, which is no write to the session.
    yield* fs.writeFileString(file(saved, ".db-wal"), "");
    yield* fs.writeFileString(file(saved, ".db-shm"), "shared memory");
    yield* touch(file(saved, ".db-wal"), ago({ hours: 1 }));
    yield* touch(file(saved, ".db-shm"), ago({ hours: 1 }));
    // Written to after the scan, two days ago: the cache does not hold what it has now.
    yield* touch(file(continued, ".db"), ago({ days: 2 }));

    const summary = yield* yield* SessionFiles.makePass;

    assert.deepInclude(summary, {
      sessions: 2,
      usageSessions: 1,
      recentSessions: 0,
      failedSessions: 0,
    });
    for (const suffix of [".db", ".db-wal", ".db-shm"]) {
      assert.isFalse(yield* fs.exists(file(saved, suffix)), suffix);
    }
    assert.isTrue(yield* fs.exists(file(continued, ".db")));

    const reloaded = makeAntigravityUsageCache();
    for (const [database, entry] of decodeAntigravityUsageCache(JSON.parse(contents))) {
      reloaded.databases.set(database, entry);
    }
    const after = yield* readAntigravityUsage([conversations], 0, reloaded);
    assert.deepEqual(
      after.files.flatMap((entry) => entry.records),
      scanned.files.flatMap((entry) => entry.records),
    );
  }).pipe(Effect.provide(layerTest({ onDelete: true }))),
);

it.effect("a database deleted while a usage scan runs keeps counting", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const file = path.join(directory, `${session(1)}.db`);
    yield* writeUsageDatabase(file, session(1));
    const cache = makeAntigravityUsageCache();
    const count = Effect.map(readAntigravityUsage([directory], 0, cache), (scanned) =>
      scanned.files.reduce((total, entry) => total + entry.records.length, 0),
    );
    assert.equal(yield* count, 1);

    // The scan lists the file and then cannot read its state, as when it goes in between.
    yield* fs.chmod(directory, 0o400);
    yield* Effect.ensuring(count, Effect.orDie(fs.chmod(directory, 0o700)));
    yield* fs.remove(file);

    assert.equal(yield* count, 1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
