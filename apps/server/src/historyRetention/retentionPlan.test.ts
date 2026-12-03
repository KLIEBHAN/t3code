import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { type RetentionThread, threadsPastRetention } from "./retentionPlan.ts";

const NOW = DateTime.makeUnsafe("2026-12-03T12:00:00.000Z");
const daysAgo = (days: number) => DateTime.formatIso(DateTime.subtract(NOW, { days }));

const thread = (threadId: string, extra: Partial<RetentionThread> = {}): RetentionThread => ({
  threadId,
  title: threadId,
  deleted: false,
  archived: false,
  settledAt: daysAgo(30),
  pinned: false,
  snoozed: false,
  running: false,
  rootThreadId: threadId,
  forkSourceThreadId: null,
  ...extra,
});

const past = (threads: ReadonlyArray<RetentionThread>) =>
  threadsPastRetention(threads, DateTime.toEpochMillis(DateTime.subtract(NOW, { days: 14 }))).map(
    (entry) => entry.threadId,
  );

it("takes only threads settled before the cutoff that nothing protects", () => {
  assert.deepEqual(
    past([
      thread("old"),
      thread("recent", { settledAt: daysAgo(13) }),
      thread("open", { settledAt: null }),
      thread("pinned", { pinned: true }),
      thread("snoozed", { snoozed: true }),
      thread("archived", { archived: true }),
      thread("deleted", { deleted: true }),
      thread("running", { running: true }),
      thread("standing", { title: "Dauerthread: Buchhaltung" }),
      thread("unreadable", { settledAt: "not a date" }),
    ]),
    ["old"],
  );
});

it("a thread under a main thread waits for it, unless that one is deleted", () => {
  assert.deepEqual(
    past([
      thread("main"),
      thread("child", { rootThreadId: "main" }),
      thread("open-main", { settledAt: null }),
      thread("child-of-open", { rootThreadId: "open-main" }),
      thread("pinned-main", { pinned: true }),
      thread("child-of-pinned", { rootThreadId: "pinned-main" }),
      thread("deleted-main", { deleted: true }),
      thread("orphan", { rootThreadId: "deleted-main" }),
      thread("lost", { rootThreadId: "never-stored" }),
    ]),
    ["main", "child", "orphan", "lost"],
  );
});

it("a source stays whole while a remaining run fork shows it, through a chain of forks", () => {
  assert.deepEqual(
    past([
      thread("source"),
      thread("fork", { forkSourceThreadId: "source" }),
      thread("open-fork", { settledAt: null, forkSourceThreadId: "fork" }),
      thread("other-source"),
      thread("old-fork", { forkSourceThreadId: "other-source" }),
      thread("freed-source"),
      thread("deleted-fork", { deleted: true, forkSourceThreadId: "freed-source" }),
    ]),
    ["other-source", "old-fork", "freed-source"],
  );
});
