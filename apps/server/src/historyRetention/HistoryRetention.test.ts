import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Settings from "../serverSettings.ts";
import * as HistoryRetention from "./HistoryRetention.ts";
import { KEPT_OUTPUT_CHARACTERS } from "./trimToolOutput.ts";

const database = SqlitePersistence.layerMemory;
const stores = Layer.mergeAll(
  database,
  EventStore.layer.pipe(Layer.provideMerge(database)),
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provideMerge(database)),
);
const eventSink = EventSink.layer.pipe(Layer.provide(stores));
const maintenance = ProjectionMaintenance.layer.pipe(Layer.provide(stores));
// What a delete does to the projections: the tombstone event, then the purge the delete queues.
const threadDeletion = Layer.unwrap(
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { purgeDeletedThread } = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    return Layer.mock(ThreadManagementService.ThreadManagementService)({
      dispatch: (command) =>
        Effect.gen(function* () {
          if (command.type !== "thread.delete") return yield* Effect.die(command.type);
          const { thread } = yield* projections.getThreadProjection(command.threadId);
          if (
            command.onlyIfSettledAt === undefined ||
            thread.settledAt === null ||
            DateTime.toEpochMillis(command.onlyIfSettledAt) !==
              DateTime.toEpochMillis(thread.settledAt)
          ) {
            return { sequence: 0, storedEvents: [] };
          }
          const storedEvents = yield* sink.write({
            events: [
              {
                id: EventId.make(`event:${command.commandId}`),
                type: "thread.deleted",
                threadId: thread.id,
                providerInstanceId,
                occurredAt: NOW,
                payload: { ...thread, deletedAt: NOW, updatedAt: NOW },
              },
            ],
          });
          yield* purgeDeletedThread(thread.id);
          return { sequence: storedEvents.at(-1)?.sequence ?? 0, storedEvents };
        }).pipe(Effect.orDie),
    });
  }),
).pipe(Layer.provide(Layer.mergeAll(stores, eventSink, maintenance)));
const layerTest = (settledHistoryRetentionDays: number | null | undefined) =>
  Layer.mergeAll(
    stores,
    OrchestrationEventStore.layer.pipe(Layer.provide(database)),
    eventSink,
    HistoryRetention.layer.pipe(
      Layer.provide(database),
      Layer.provide(threadDeletion),
      Layer.provide(
        Settings.ServerSettingsService.layerTest(
          settledHistoryRetentionDays === undefined ? {} : { settledHistoryRetentionDays },
        ),
      ),
    ),
  );

const NOW = DateTime.makeUnsafe("2026-12-03T12:00:00.000Z");
const daysAgo = (days: number) => DateTime.subtract(NOW, { days });
const providerInstanceId = ProviderInstanceId.make("codex");
const providerDriver = ProviderDriverKind.make("codex");
const LONG_OUTPUT = Array.from({ length: 2000 }, (_, index) => `line ${index}`).join("\n");
const IMAGE = "iVBORw0KGgo".repeat(2000);

function thread(
  id: string,
  settledAt: DateTime.Utc | null,
  subagentOf?: OrchestrationV2AppThread,
): OrchestrationV2AppThread {
  const threadId = ThreadId.make(id);
  return {
    id: threadId,
    projectId: ProjectId.make("project:history-retention"),
    title: id,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage:
      subagentOf === undefined
        ? { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null }
        : {
            rootThreadId: subagentOf.lineage.rootThreadId,
            parentThreadId: subagentOf.id,
            relationshipToParent: "subagent",
          },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: daysAgo(60),
    updatedAt: daysAgo(60),
    archivedAt: null,
    settledOverride: settledAt === null ? null : "settled",
    settledAt,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

const itemId = (threadId: ThreadId, key: string) => TurnItemId.make(`turn-item:${threadId}:${key}`);

function items(threadId: ThreadId): ReadonlyArray<OrchestrationV2TurnItem> {
  const base = (key: string, ordinal: number) => ({
    id: itemId(threadId, key),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: key,
    startedAt: daysAgo(60),
    completedAt: daysAgo(60),
    updatedAt: daysAgo(60),
  });
  const image = { type: "image", mimeType: "image/png", data: IMAGE };
  return [
    {
      ...base("command", 10),
      type: "command_execution",
      input: "make",
      output: LONG_OUTPUT,
      exitCode: 0,
    },
    {
      ...base("screenshot", 20),
      type: "dynamic_tool",
      toolName: "read",
      input: { path: "/tmp/shot.png" },
      output: { content: [image, { type: "text", text: "Read image file" }] },
    },
    {
      ...base("viewed", 30),
      type: "dynamic_tool",
      toolName: "read",
      viewedImagePath: "/tmp/shown.png",
      input: { path: "/tmp/shown.png" },
      output: { content: [image] },
    },
    { ...base("reasoning", 40), type: "reasoning", text: LONG_OUTPUT, streaming: false },
  ];
}

const write = (events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    Effect.forEach(
      events,
      (event, index) =>
        sink.write({
          events: [
            {
              ...event,
              id: EventId.make(`event:${event.threadId}:${event.type}:${index}:${events.length}`),
            } as OrchestrationV2DomainEvent,
          ],
        }),
      { discard: true },
    ),
  );

const writeThread = (value: OrchestrationV2AppThread) =>
  write([
    {
      type: "thread.created",
      threadId: value.id,
      providerInstanceId,
      occurredAt: NOW,
      payload: value,
    },
    ...items(value.id).map((payload) => ({
      type: "turn-item.updated" as const,
      threadId: value.id,
      occurredAt: NOW,
      payload,
    })),
  ]);

const storedItems = (threadId: ThreadId) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly turn_item_id: string; readonly payload_json: string }>`
      SELECT turn_item_id, payload_json FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} ORDER BY ordinal
    `,
  );

const storedBytes = (rows: ReadonlyArray<{ readonly payload_json: string }>) =>
  rows.reduce((bytes, row) => bytes + Buffer.byteLength(row.payload_json, "utf8"), 0);

const trimmedEnd = (text: string) =>
  `[${(text.length - KEPT_OUTPUT_CHARACTERS).toLocaleString("en-US")} earlier characters removed to save space]\n${text.slice(-KEPT_OUTPUT_CHARACTERS)}`;

it.effect("trims the tool output of threads settled past the retention, once per settlement", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    const retention = yield* HistoryRetention.HistoryRetention;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const old = thread("thread:old", daysAgo(15));
    const recent = thread("thread:recent", daysAgo(13));
    const open = thread("thread:open", null);
    const running = thread("thread:running", daysAgo(15));
    yield* Effect.forEach([old, recent, open, running], writeThread, { discard: true });
    yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('run:running', ${running.id}, 1, 'codex', 'running', '2026-12-03T11:00:00.000Z', '{}')
      `,
    );
    const before = {
      old: yield* storedItems(old.id),
      recent: yield* storedItems(recent.id),
      open: yield* storedItems(open.id),
      running: yield* storedItems(running.id),
    };

    const summary = yield* retention.run;

    const after = yield* storedItems(old.id);
    assert.deepEqual(summary, {
      threads: 1,
      items: 2,
      bytes: storedBytes(before.old) - storedBytes(after),
      deletedThreads: 0,
    });
    assert.isAbove(summary.bytes, IMAGE.length);
    const command = yield* projections.getTurnItem({
      threadId: old.id,
      itemId: itemId(old.id, "command"),
    });
    assert.equal(
      command?.type === "command_execution" ? command.output : null,
      trimmedEnd(LONG_OUTPUT),
    );
    const screenshot = yield* projections.getTurnItem({
      threadId: old.id,
      itemId: itemId(old.id, "screenshot"),
    });
    assert.deepEqual(screenshot?.type === "dynamic_tool" ? screenshot.output : null, {
      content: [
        { type: "text", text: "[image/png image removed to save space]" },
        { type: "text", text: "Read image file" },
      ],
    });
    // What the chat shows inline and what is no tool output stay byte for byte, as do other threads.
    assert.deepEqual(after.slice(2), before.old.slice(2));
    assert.deepEqual(yield* storedItems(recent.id), before.recent);
    assert.deepEqual(yield* storedItems(open.id), before.open);
    assert.deepEqual(yield* storedItems(running.id), before.running);

    // A finished thread is not read again, so output written under the same settlement stays.
    const late = { ...items(old.id)[0]!, id: itemId(old.id, "late"), ordinal: 50 };
    yield* write([{ type: "turn-item.updated", threadId: old.id, occurredAt: NOW, payload: late }]);
    assert.deepInclude(yield* retention.run, { threads: 0, items: 0 });

    yield* write([
      {
        type: "thread.settled",
        threadId: old.id,
        providerInstanceId,
        occurredAt: NOW,
        payload: { ...old, settledAt: DateTime.subtract(NOW, { days: 14, hours: 1 }) },
      },
    ]);
    assert.deepInclude(yield* retention.run, { threads: 1, items: 1 });
  }).pipe(Effect.provide(layerTest(undefined))),
);

const continued = thread("thread:continued", daysAgo(15));
const forked = thread("thread:forked", daysAgo(15));
const mainThread = thread("thread:pinned-main", daysAgo(15));
const sideThread: OrchestrationV2AppThread = {
  ...thread("thread:under-pinned-main", daysAgo(15)),
  lineage: {
    rootThreadId: mainThread.id,
    parentThreadId: mainThread.id,
    relationshipToParent: null,
  },
};
// The pass rests between batches, so each of these can happen after it planned a thread.
const changesDuringThePass: ReadonlyArray<{
  readonly name: string;
  readonly threads: ReadonlyArray<OrchestrationV2AppThread>;
  readonly change: Omit<OrchestrationV2DomainEvent, "id">;
}> = [
  {
    name: "a thread unsettled during the pass keeps its output",
    threads: [continued],
    change: {
      type: "thread.unsettled",
      threadId: continued.id,
      providerInstanceId,
      occurredAt: NOW,
      payload: { ...continued, settledOverride: "active", settledAt: null },
    },
  },
  {
    name: "a thread whose main thread is pinned during the pass keeps its output",
    threads: [sideThread, mainThread],
    change: {
      type: "thread.pinned",
      threadId: mainThread.id,
      providerInstanceId,
      occurredAt: NOW,
      payload: { ...mainThread, pinnedAt: NOW },
    },
  },
  {
    name: "a thread forked during the pass keeps the output its fork shows",
    threads: [forked],
    change: {
      type: "thread.created",
      threadId: ThreadId.make("thread:open-fork"),
      providerInstanceId,
      occurredAt: NOW,
      payload: {
        ...thread("thread:open-fork", null),
        lineage: {
          rootThreadId: forked.id,
          parentThreadId: forked.id,
          relationshipToParent: "fork",
        },
        forkedFrom: { type: "run", threadId: forked.id, runId: RunId.make("run:forked") },
      },
    },
  },
];

it.effect.each(changesDuringThePass)("$name", ({ threads, change }) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    const retention = yield* HistoryRetention.HistoryRetention;
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    yield* Effect.forEach(threads, writeThread, { discard: true });
    const before = yield* Effect.forEach(threads, (entry) => storedItems(entry.id));
    let changed = false;
    const changeBeforeItemScan: Statement.Transformer = (statement) => {
      if (changed || !statement.compile()[0].includes("octet_length(payload_json) >")) {
        return Effect.succeed(statement);
      }
      changed = true;
      return write([change]).pipe(
        Effect.provideService(EventSink.EventSinkV2, sink),
        Effect.orDie,
        Effect.as(statement),
      );
    };

    const summary = yield* retention.run.pipe(
      Effect.provideService(Statement.CurrentTransformer, changeBeforeItemScan),
    );

    assert.isTrue(changed);
    assert.deepInclude(summary, { threads: 0, items: 0 });
    assert.deepEqual(yield* Effect.forEach(threads, (entry) => storedItems(entry.id)), before);
    assert.deepEqual(yield* sql`SELECT thread_id FROM fork_history_retention`, []);
  }).pipe(Effect.provide(layerTest(14))),
);

it.effect("keeps everything while the setting is off", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    const retention = yield* HistoryRetention.HistoryRetention;
    const old = thread("thread:kept", daysAgo(400));
    yield* writeThread(old);
    const before = yield* storedItems(old.id);

    assert.deepInclude(yield* retention.run, { threads: 0, items: 0 });
    assert.deepEqual(yield* storedItems(old.id), before);
  }).pipe(Effect.provide(layerTest(null))),
);

/** The task a main thread holds for a subagent thread, as a finished delegation leaves it. */
function task(main: OrchestrationV2AppThread, child: OrchestrationV2AppThread) {
  const id = NodeId.make(`subagent:${child.id}`);
  const shared = {
    origin: "provider_native" as const,
    driver: providerDriver,
    providerInstanceId,
    childThreadId: child.id,
    prompt: "Review the migration",
    progress: "Done",
    result: "No findings",
    title: "Review",
    startedAt: daysAgo(60),
    completedAt: daysAgo(60),
    updatedAt: daysAgo(60),
  };
  return [
    {
      type: "subagent.updated" as const,
      threadId: main.id,
      occurredAt: NOW,
      payload: {
        ...shared,
        id,
        threadId: main.id,
        runId: null,
        parentNodeId: NodeId.make(`node:${main.id}`),
        createdBy: "agent" as const,
        providerThreadId: null,
        nativeTaskRef: { driver: providerDriver, nativeId: child.id, strength: "strong" as const },
        model: null,
        status: "completed" as const,
      },
    },
    {
      type: "turn-item.updated" as const,
      threadId: main.id,
      occurredAt: NOW,
      payload: {
        ...shared,
        id: itemId(main.id, "task"),
        threadId: main.id,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 60,
        status: "completed" as const,
        type: "subagent" as const,
        subagentId: id,
      },
    },
  ];
}

const deletedThreadIds = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql<{ readonly thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NOT NULL ORDER BY thread_id
  `,
).pipe(Effect.map((rows) => rows.map((row) => row.thread_id)));

it.effect("deletes the subagent threads of long-settled and of deleted main threads", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    const retention = yield* HistoryRetention.HistoryRetention;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const main = thread("thread:main", daysAgo(15));
    const child = thread("thread:child", daysAgo(15), main);
    const grandchild = thread("thread:grandchild", daysAgo(15), child);
    const recentMain = thread("thread:recent-main", daysAgo(3));
    const recentChild = thread("thread:recent-child", daysAgo(3), recentMain);
    const goneMain = thread("thread:gone-main", daysAgo(3));
    const orphan = thread("thread:orphan", daysAgo(3), goneMain);
    yield* Effect.forEach(
      [main, child, grandchild, recentMain, recentChild, goneMain, orphan],
      writeThread,
      { discard: true },
    );
    yield* write([
      ...task(main, child),
      {
        type: "thread.deleted",
        threadId: goneMain.id,
        providerInstanceId,
        occurredAt: NOW,
        payload: { ...goneMain, deletedAt: NOW },
      },
    ]);
    const recentBefore = yield* storedItems(recentChild.id);

    const summary = yield* retention.run;

    assert.deepInclude(summary, { deletedThreads: 3, threads: 1, items: 2 });
    assert.deepEqual(yield* deletedThreadIds, [child.id, goneMain.id, grandchild.id, orphan.id]);
    assert.deepEqual(yield* storedItems(child.id), []);
    assert.deepEqual(yield* storedItems(recentChild.id), recentBefore);
    // The main thread still tells what the subagent was asked and what it answered.
    const kept = yield* projections.getThreadProjection(main.id);
    assert.deepInclude(kept.subagents[0], {
      childThreadId: child.id,
      prompt: "Review the migration",
      result: "No findings",
    });
    assert.deepInclude(
      kept.turnItems.find((item) => item.type === "subagent"),
      { childThreadId: child.id, prompt: "Review the migration", result: "No findings" },
    );
    assert.deepInclude(yield* retention.run, { deletedThreads: 0, threads: 0 });
  }).pipe(Effect.provide(layerTest(14))),
);

it.effect("a subagent thread continued since the plan is not deleted", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
    const retention = yield* HistoryRetention.HistoryRetention;
    const sink = yield* EventSink.EventSinkV2;
    const main = thread("thread:busy-main", daysAgo(15));
    const child = thread("thread:continued-child", daysAgo(15), main);
    yield* Effect.forEach([main, child], writeThread, { discard: true });
    let unsettled = false;
    const unsettleBeforeDeletion: Statement.Transformer = (statement) => {
      if (unsettled || !statement.compile()[0].includes("lineage.rootThreadId') END = ")) {
        return Effect.succeed(statement);
      }
      unsettled = true;
      return write([
        {
          type: "thread.unsettled",
          threadId: child.id,
          providerInstanceId,
          occurredAt: NOW,
          payload: { ...child, settledOverride: "active", settledAt: null },
        },
      ]).pipe(
        Effect.provideService(EventSink.EventSinkV2, sink),
        Effect.orDie,
        Effect.as(statement),
      );
    };

    const summary = yield* retention.run.pipe(
      Effect.provideService(Statement.CurrentTransformer, unsettleBeforeDeletion),
    );

    assert.isTrue(unsettled);
    assert.equal(summary.deletedThreads, 0);
    assert.deepEqual(yield* deletedThreadIds, []);
  }).pipe(Effect.provide(layerTest(14))),
);
