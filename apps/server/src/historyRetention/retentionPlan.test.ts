import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { type RetentionThread, planRetention } from "./retentionPlan.ts";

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
  subagent: false,
  parentThreadId: null,
  rootThreadId: threadId,
  forkSourceThreadId: null,
  ...extra,
});
const subagent = (threadId: string, parentThreadId: string, extra: Partial<RetentionThread> = {}) =>
  thread(threadId, { subagent: true, parentThreadId, rootThreadId: parentThreadId, ...extra });

const plan = (threads: ReadonlyArray<RetentionThread>) => {
  const { trim, remove } = planRetention(
    threads,
    DateTime.toEpochMillis(DateTime.subtract(NOW, { days: 14 })),
  );
  return {
    trim: trim.map((entry) => entry.threadId),
    remove: remove.map((entry) => entry.threadId),
  };
};

it("trims only threads settled before the cutoff that nothing protects", () => {
  assert.deepEqual(
    plan([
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
    { trim: ["old"], remove: [] },
  );
});

it("a thread under a main thread waits for it", () => {
  assert.deepEqual(
    plan([
      thread("main"),
      thread("side", { parentThreadId: "main", rootThreadId: "main" }),
      thread("open-main", { settledAt: null }),
      thread("side-of-open", { parentThreadId: "open-main", rootThreadId: "open-main" }),
      subagent("subagent-of-open", "open-main"),
      thread("pinned-main", { pinned: true }),
      subagent("subagent-of-pinned", "pinned-main"),
      subagent("remote", "never-stored"),
    ]),
    // A main thread on another machine protects nothing, but nothing is deleted for it either.
    { trim: ["main", "side", "remote"], remove: [] },
  );
});

it("a source stays whole while a remaining run fork shows it, through a chain of forks", () => {
  assert.deepEqual(
    plan([
      thread("source"),
      subagent("subagent-of-source", "source"),
      thread("fork", { forkSourceThreadId: "source" }),
      thread("open-fork", { settledAt: null, forkSourceThreadId: "fork" }),
      thread("other-source"),
      thread("old-fork", { forkSourceThreadId: "other-source" }),
      thread("freed-source"),
      thread("deleted-fork", { deleted: true, forkSourceThreadId: "freed-source" }),
    ]),
    // The subagent of a source that stays whole is trimmed, not deleted.
    { trim: ["subagent-of-source", "other-source", "old-fork", "freed-source"], remove: [] },
  );
});

it("removes the subagent threads of long-settled and of deleted main threads, children first", () => {
  assert.deepEqual(
    plan([
      thread("main"),
      subagent("child", "main"),
      subagent("grandchild", "child", { rootThreadId: "main" }),
      subagent("recent-child", "main", { settledAt: daysAgo(3) }),
      subagent("open-child", "main", { settledAt: null }),
      subagent("pinned-child", "main", { pinned: true }),
      // Deleting this one would take its side chat along.
      subagent("child-with-side-chat", "main"),
      thread("side-chat", { parentThreadId: "child-with-side-chat", rootThreadId: "main" }),
      thread("recent-main", { settledAt: daysAgo(3) }),
      subagent("child-of-recent", "recent-main"),
      thread("deleted-main", { deleted: true }),
      subagent("orphan", "deleted-main", { settledAt: daysAgo(3) }),
      subagent("open-orphan", "deleted-main", { settledAt: null }),
      subagent("deleted-child", "main", { deleted: true }),
      subagent("orphan-of-child", "deleted-child", { rootThreadId: "main", settledAt: daysAgo(3) }),
    ]),
    {
      trim: ["main", "child-with-side-chat", "side-chat"],
      remove: ["grandchild", "child", "orphan", "orphan-of-child"],
    },
  );
});
