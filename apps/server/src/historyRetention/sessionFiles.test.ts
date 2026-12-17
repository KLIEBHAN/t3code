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

const layerTest = (antigravitySessionFilesOnDelete: boolean) =>
  Layer.mergeAll(
    SqlitePersistence.layerMemory,
    Settings.ServerSettingsService.layerTest({ antigravitySessionFilesOnDelete }),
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

/** One profile with the files Antigravity keeps for each session, last written three days ago. */
const writeProfile = Effect.fnUntraced(function* (sessionIds: ReadonlyArray<string>) {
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
  const written = seconds(ago({ days: 3 }));
  for (const file of sessionIds.flatMap(filesOf)) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "0123456789");
    yield* fs.utimes(file, written, written);
  }
  for (const sessionId of sessionIds) {
    yield* fs.utimes(path.join(acp, "brain", sessionId), written, written);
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
  const threads = [
    { threadId: "gone", title: DELETED_THREAD_TITLE, deletedAt: "2026-12-10T12:00:00.000Z" },
    { threadId: "gone-too", title: DELETED_THREAD_TITLE, deletedAt: "2026-12-11T12:00:00.000Z" },
    // A living run fork still shows it, so upstream's purge has left it alone.
    { threadId: "shown", title: "Fix the build", deletedAt: "2026-12-10T12:00:00.000Z" },
    { threadId: "just-gone", title: DELETED_THREAD_TITLE, deletedAt: "2026-12-17T11:00:00.000Z" },
    { threadId: "living", title: "Fix the build", deletedAt: null },
  ];
  const released = SessionFiles.releasedSessions(
    [
      { sessionId: "current", threadId: "gone" },
      { sessionId: "earlier", threadId: "gone" },
      { sessionId: "both-gone", threadId: "gone" },
      { sessionId: "both-gone", threadId: "gone-too" },
      { sessionId: "shown", threadId: "shown" },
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
    const [current, earlier, living, shared, recent, unreferenced, linked] = [
      1, 2, 3, 4, 5, 6, 7,
    ].map(session) as [string, string, string, string, string, string, string];
    yield* writeThread("gone", DELETED_THREAD_TITLE, ago({ days: 3 }));
    yield* writeThread("living", "Fix the build", null);
    yield* writeSessions("gone", current, earlier, shared, recent, linked);
    yield* writeSessions("living", living, shared);
    const profile = yield* writeProfile([current, earlier, living, shared, recent, unreferenced]);
    // The agent wrote to this session an hour ago.
    yield* fs.utimes(
      path.join(profile.acp, "conversations", `${recent}.db-wal`),
      seconds(NOW),
      seconds(ago({ hours: 1 })),
    );
    // A link in the profile must not lead the pass to a file outside it.
    const outside = path.join(yield* fs.makeTempDirectoryScoped(), "outside.db");
    yield* fs.writeFileString(outside, "outside");
    yield* fs.symlink(outside, path.join(profile.acp, "conversations", `${linked}.db`));

    const pass = yield* SessionFiles.makePass;
    const summary = yield* pass;

    assert.deepEqual(summary, {
      sessions: 2,
      // Four files of ten bytes for each session.
      bytes: 80,
      recentSessions: 1,
      failedSessions: 0,
      unreferencedSessions: 1,
    });
    assert.deepEqual(
      yield* Effect.forEach([current, earlier, living, shared, recent, unreferenced], profile.left),
      [0, 0, 4, 4, 4, 4],
    );
    assert.isFalse(yield* fs.exists(path.join(profile.acp, "brain", current)));
    assert.equal(yield* fs.readFileString(outside), "outside");
    assert.equal(yield* fs.readFileString(profile.token), "secret");
    const { logsDir } = yield* ServerConfig.ServerConfig;
    const line: unknown = JSON.parse(
      yield* fs.readFileString(path.join(logsDir, "antigravity-session-files.ndjson")),
    );
    assert.deepInclude(line, { sessions: 2, bytes: 80, unreferencedSessions: 1 });

    assert.deepInclude(yield* pass, { sessions: 0, recentSessions: 1 });
  }).pipe(Effect.provide(layerTest(true))),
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
