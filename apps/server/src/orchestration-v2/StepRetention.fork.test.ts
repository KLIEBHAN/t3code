import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import {
  makeDynamicToolItem,
  makeThread,
  TEST_PROVIDER_DRIVER,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const database = SqlitePersistence.layerMemory;
const stores = Layer.mergeAll(
  database,
  EventStore.layer.pipe(Layer.provide(database)),
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(database)),
);
const layerTest = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProjectionMaintenance.layer.pipe(Layer.provide(stores)),
);

it.effect("deleting old tool calls leaves the owner's threads and those under them whole", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const sink = yield* EventSink.EventSinkV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const under = (root: string, parent = root): Partial<OrchestrationV2AppThread> => ({
      lineage: {
        rootThreadId: ThreadId.make(root),
        parentThreadId: ThreadId.make(parent),
        relationshipToParent: "subagent",
      },
    });
    const threads: Record<string, Partial<OrchestrationV2AppThread>> = {
      plain: {},
      "plain-child": under("plain"),
      // Only the exact prefix marks a standing thread.
      similar: { title: "Dauerthreads aufräumen" },
      "deleted-owner": { title: "Dauerthread: Alt", deletedAt: now },
      "orphaned-child": under("deleted-owner"),
      standing: { title: "Dauerthread: Buchhaltung" },
      "standing-child": under("standing"),
      "standing-grandchild": under("plain", "standing-child"),
      pinned: { pinnedAt: now },
      snoozed: { snoozedUntil: DateTime.add(now, { days: 365 }) },
      archived: { archivedAt: now },
    };
    const log = "line\n".repeat(4_000);
    for (const [id, overrides] of Object.entries(threads)) {
      const threadId = ThreadId.make(id);
      const {
        toolName: _toolName,
        input: _input,
        output: _output,
        type: _type,
        ...compaction
      } = makeDynamicToolItem(threadId, TurnItemId.make(`${id}/compaction`), now, { ordinal: 2 });
      yield* sink.write({
        events: [
          threadCreatedEvent(`event:${id}`, makeThread(threadId, now, overrides)),
          turnItemUpdatedEvent(
            `event:${id}:tool`,
            makeDynamicToolItem(threadId, TurnItemId.make(`${id}/tool`), now, {
              ordinal: 1,
              output: log,
            }),
          ),
          turnItemUpdatedEvent(`event:${id}:compaction`, {
            ...compaction,
            type: "compaction",
            driver: TEST_PROVIDER_DRIVER,
          }),
        ],
      });
    }
    const changed = Effect.filter(
      Object.keys(threads).filter((id) => id !== "deleted-owner"),
      (id) =>
        Effect.map(projections.getThreadProjection(ThreadId.make(id)), ({ turnItems }) => {
          const tool = turnItems.find((item) => item.id === `${id}/tool`);
          return !(tool?.type === "dynamic_tool" && tool.output === log);
        }),
    );

    // Two days on, subagent steps go and output from before the compaction shrinks.
    yield* TestClock.adjust("2 days");
    yield* maintenance.pruneSteps();
    const unprotected = ["plain", "plain-child", "similar", "orphaned-child"];
    assert.deepEqual(yield* changed, unprotected);
    yield* TestClock.adjust("60 days");
    yield* maintenance.pruneSteps();
    assert.deepEqual(yield* changed, unprotected);
  }).pipe(Effect.provide(layerTest)),
);
