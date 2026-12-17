import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { DELETED_THREAD_TITLE } from "../orchestration-v2/ProjectionMaintenance.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Settings from "../serverSettings.ts";
import * as SessionFiles from "./sessionFiles.ts";

const NOW = DateTime.makeUnsafe("2026-12-17T12:00:00.000Z");
const ago = (duration: Parameters<typeof DateTime.subtract>[1]) => DateTime.subtract(NOW, duration);
const seconds = (time: DateTime.Utc) => DateTime.toEpochMillis(time) / 1000;
const session = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;

const layerTest = (
  antigravitySessionFilesOnDelete: boolean,
  usageHistoryRetentionDays: number | "unlimited" = 92,
) =>
  Layer.mergeAll(
    SqlitePersistence.layerMemory,
    Settings.ServerSettingsService.layerTest({
      antigravitySessionFilesOnDelete,
      usageHistoryRetentionDays,
    }),
    ServerConfig.layerTest(process.cwd(), { prefix: "session-files-" }).pipe(
      Layer.provideMerge(NodeServices.layer),
    ),
  );

const writeThread = (threadId: string, title: string, deletedAt: DateTime.Utc | null) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, deleted_at, payload_json
      )
      VALUES (
        ${threadId}, 'project', ${title}, 'antigravity', 'full-access', 'default',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
        ${deletedAt === null ? null : DateTime.formatIso(deletedAt)}, '{}'
      )
    `,
  );

/** The session the thread's provider thread has now, and those its earlier attempts ran in. */
const writeSessions = (threadId: string, current: string, ...earlier: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_provider_threads (
        provider_thread_id, thread_id, provider, status, updated_at, payload_json
      )
      VALUES (
        ${`provider-thread:${threadId}`}, ${threadId}, 'antigravity', 'idle',
        '2026-01-01T00:00:00.000Z', ${JSON.stringify({ nativeThreadRef: { nativeId: current } })}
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

it("releases a session only once every thread that names it is deleted and purged", () => {
  const purged = { title: DELETED_THREAD_TITLE, hasRuns: false, nativeChild: false };
  const threads = [
    { ...purged, threadId: "gone", deletedAt: "2026-12-10T12:00:00.000Z" },
    { ...purged, threadId: "gone-too", deletedAt: "2026-12-11T12:00:00.000Z" },
    // A living run fork still shows it, so upstream's purge has left it alone.
    { ...purged, threadId: "shown", title: "Fix the build", deletedAt: "2026-12-10T12:00:00.000Z" },
    // The user gave it the placeholder title; its runs show that the purge has not come.
    { ...purged, threadId: "renamed", hasRuns: true, deletedAt: "2026-12-10T12:00:00.000Z" },
    { ...purged, threadId: "worker", nativeChild: true, deletedAt: "2026-12-10T12:00:00.000Z" },
    { ...purged, threadId: "just-gone", deletedAt: "2026-12-17T11:00:00.000Z" },
    { ...purged, threadId: "living", title: "Fix the build", deletedAt: null },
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
    DateTime.toEpochMillis(ago({ days: 1 })),
  );
  assert.deepEqual([...released].sort(), ["both-gone", "current", "earlier"]);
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
    const counted = "aaaaaaaa-1111-4111-8111-111111111111";
    yield* writeThread("gone", DELETED_THREAD_TITLE, ago({ days: 3 }));
    yield* writeThread("renamed", DELETED_THREAD_TITLE, ago({ days: 3 }));
    yield* writeThread("worker", DELETED_THREAD_TITLE, ago({ days: 3 }));
    yield* writeThread("living", "Fix the build", null);
    yield* writeSessions("gone", current, earlier, shared, recent, mailbox, linked, counted);
    yield* writeSessions("renamed", renamed);
    yield* writeSessions("worker", worker);
    yield* writeSessions("living", living, shared);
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
  }).pipe(Effect.provide(layerTest(true))),
);

it.effect("keeps every session database while the usage history is kept without limit", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    yield* writeThread("gone", DELETED_THREAD_TITLE, ago({ days: 3 }));
    yield* writeSessions("gone", session(1));
    const profile = yield* writeProfile([session(1)]);

    const summary = yield* yield* SessionFiles.makePass;

    assert.deepInclude(summary, { sessions: 1, bytes: 20, usageSessions: 1 });
    assert.equal(yield* profile.left(session(1)), 2);
  }).pipe(Effect.provide(layerTest(true, "unlimited"))),
);

it.effect("leaves every session file while the setting is off", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    yield* writeThread("gone", DELETED_THREAD_TITLE, ago({ days: 3 }));
    yield* writeSessions("gone", session(1));
    const profile = yield* writeProfile([session(1)]);

    assert.isUndefined(yield* yield* SessionFiles.makePass);

    assert.equal(yield* profile.left(session(1)), 4);
  }).pipe(Effect.provide(layerTest(false))),
);
