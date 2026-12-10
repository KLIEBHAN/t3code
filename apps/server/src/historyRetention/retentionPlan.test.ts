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
  updatedAt: daysAgo(30),
  pinned: false,
  snoozed: false,
  running: false,
  subagent: false,
  parentThreadId: null,
  rootThreadId: threadId,
  forkSourceThreadId: null,
  ...extra,
});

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
// Threads that are no subagent threads are never removed.
const past = (threads: ReadonlyArray<RetentionThread>) => plan(threads).trim;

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

it("removes the subagent threads of long-settled and of deleted main threads, children first", () => {
  const subagent = (
    threadId: string,
    parentThreadId: string,
    extra: Partial<RetentionThread> = {},
  ) => thread(threadId, { subagent: true, parentThreadId, rootThreadId: "main", ...extra });
  const recently = { settledAt: daysAgo(3), updatedAt: daysAgo(3) };
  assert.deepEqual(
    plan([
      thread("main"),
      subagent("child", "main"),
      subagent("grandchild", "child"),
      subagent("recent-child", "main", recently),
      subagent("open-child", "main", { settledAt: null }),
      subagent("pinned-child", "main", { pinned: true }),
      // Deleting this one would take its side chat along.
      subagent("child-with-side-chat", "main"),
      thread("side-chat", { parentThreadId: "child-with-side-chat", rootThreadId: "main" }),
      thread("recent-main", recently),
      subagent("child-of-recent", "recent-main", { rootThreadId: "recent-main" }),
      thread("deleted-main", { deleted: true }),
      subagent("orphan", "deleted-main", { rootThreadId: "deleted-main", ...recently }),
      subagent("open-orphan", "deleted-main", { rootThreadId: "deleted-main", settledAt: null }),
      subagent("deleted-child", "main", { deleted: true }),
      subagent("orphan-of-child", "deleted-child", recently),
      // A main thread on another machine protects nothing, but nothing is deleted for it either.
      subagent("remote", "never-stored", { rootThreadId: "never-stored" }),
      // The open fork shows its source, which stays whole, so the source's subagent stays too.
      thread("source"),
      subagent("subagent-of-source", "source", { rootThreadId: "source" }),
      thread("open-fork", {
        settledAt: null,
        parentThreadId: "source",
        rootThreadId: "source",
        forkSourceThreadId: "source",
      }),
      // A subagent of a living fork whose main thread was deleted waits for the fork's retention.
      thread("recent-fork-of-deleted-main", {
        ...recently,
        parentThreadId: "deleted-main",
        rootThreadId: "deleted-main",
      }),
      subagent("subagent-of-recent-fork", "recent-fork-of-deleted-main", {
        rootThreadId: "deleted-main",
        ...recently,
      }),
      thread("old-fork-of-deleted-main", {
        parentThreadId: "deleted-main",
        rootThreadId: "deleted-main",
      }),
      subagent("old-subagent-of-old-fork", "old-fork-of-deleted-main", {
        rootThreadId: "deleted-main",
      }),
      subagent("recent-subagent-of-old-fork", "old-fork-of-deleted-main", {
        rootThreadId: "deleted-main",
        ...recently,
      }),
      // An orphaned subagent under a pinned main thread stays out of the remove plan.
      thread("pinned-main", { pinned: true }),
      subagent("deleted-child-of-pinned", "pinned-main", {
        rootThreadId: "pinned-main",
        deleted: true,
      }),
      subagent("orphan-under-pinned", "deleted-child-of-pinned", {
        rootThreadId: "pinned-main",
        ...recently,
      }),
      // An orphaned subagent still referenced by a living run fork is not removed.
      subagent("forked-orphan", "deleted-main", { rootThreadId: "deleted-main" }),
      thread("run-fork-of-orphan", {
        settledAt: null,
        forkSourceThreadId: "forked-orphan",
      }),
    ]),
    {
      trim: [
        "main",
        "child-with-side-chat",
        "side-chat",
        "remote",
        "subagent-of-source",
        "old-fork-of-deleted-main",
      ],
      remove: ["grandchild", "child", "orphan", "orphan-of-child", "old-subagent-of-old-fork"],
    },
  );
});
