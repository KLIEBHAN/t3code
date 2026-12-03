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
  updatedAt: daysAgo(30),
  pinned: false,
  snoozed: false,
  running: false,
  parentThreadId: null,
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
      thread("recent", { settledAt: daysAgo(13), updatedAt: daysAgo(13) }),
      // Auto-settle dated this one back to its last activity three weeks ago.
      thread("settled-today", { settledAt: daysAgo(21), updatedAt: daysAgo(0) }),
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

it("a thread under a fork waits for the fork as well as for the main thread", () => {
  const under = (threadId: string, parentThreadId: string, extra: Partial<RetentionThread> = {}) =>
    thread(threadId, { parentThreadId, rootThreadId: "main", ...extra });
  assert.deepEqual(
    past([
      thread("main"),
      under("open-fork", "main", { settledAt: null, forkSourceThreadId: "main" }),
      under("subagent-of-open-fork", "open-fork"),
      under("nested-below-open-fork", "subagent-of-open-fork"),
      under("standing-fork", "main", { title: "Dauerthread: Wartung" }),
      under("subagent-of-standing-fork", "standing-fork"),
      under("old-side-chat", "main"),
      under("subagent-of-old-side-chat", "old-side-chat"),
      under("deleted-subagent", "main", { deleted: true }),
      under("below-deleted-subagent", "deleted-subagent"),
    ]),
    // The open fork still shows the main thread, so that one stays whole too.
    ["old-side-chat", "subagent-of-old-side-chat", "below-deleted-subagent"],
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
