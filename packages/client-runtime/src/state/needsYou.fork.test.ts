import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import { inboxRows, makeNeedsYouAtoms, NO_OPEN_ROW } from "./needsYou.ts";
import { v2Now, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

const local = EnvironmentId.make("local");
const question = {
  ...v2ThreadShell,
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make("choose"),
    kind: "user_input",
    createdAt: v2Now,
  },
} as const;

it.each(["mobile", "desktop"] as const)(
  "opens just the selected arrival and keeps the previous %s card",
  (surface) => {
    const first = presentThreadShell(local, question);
    const remote = presentThreadShell(EnvironmentId.make("remote"), question);
    const other = presentThreadShell(local, { ...question, id: ThreadId.make("other") });
    const start = inboxRows(NO_OPEN_ROW, [first], [], surface);
    const waiting = [first, other, remote];
    const held = inboxRows(start.row, waiting, [], surface);
    const opened = inboxRows(held.reveal(remote), waiting, [], surface);
    expect(opened.waiting.find((entry) => entry.key === opened.row.jumpedTo)?.thread).toBe(remote);
    expect(opened.shortcuts.map((shortcut) => shortcut.kind)).toEqual(["arrivals", "back"]);
    const after = inboxRows(opened.row, [first, other], [], surface);
    expect(after.row.open).toBe(start.row.open);
  },
);

it("keeps a watch separate from running agents and shows each thread once with its open PRs", () => {
  const date = "2026-06-20T00:00:00.000Z";
  const pr: ThreadPullRequestLink = {
    host: "github.com",
    repository: "team/project",
    number: 7,
    source: "manual",
    url: "https://github.com/team/project/pull/7",
    linkedAt: date,
    stack: null,
    snapshot: {
      title: "Test",
      headBranch: "test",
      baseBranch: "main",
      state: "open",
      isDraft: false,
      syncedAt: date,
      updatedAt: date,
      checksState: "pending",
    },
  };
  const run = { ...v2ThreadShell, latestRunId: RunId.make("run"), status: "running" } as const;
  const watch = {
    ...v2ThreadShell,
    pullRequests: [
      pr,
      { ...pr, number: 8, snapshot: { ...pr.snapshot!, state: "merged" } },
      { ...pr, number: 9, source: "stack-dismissed" },
    ],
    pendingBackgroundTasks: [
      { taskId: "pull-request-watch:github.com/team/project#7", kind: "monitor", awaited: true },
    ],
  } as const;
  const threads = [
    presentThreadShell(local, watch),
    presentThreadShell(local, { ...run, id: ThreadId.make("busy"), runningSubagentCount: 2 }),
    presentThreadShell(local, { ...run, id: ThreadId.make("failed"), status: "failed" }),
    presentThreadShell(local, { ...watch, ...question, id: ThreadId.make("question") }),
    presentThreadShell(local, {
      ...watch,
      id: ThreadId.make("settled"),
      settledOverride: "settled",
    }),
    {
      ...presentThreadShell(local, run),
      id: ThreadId.make("snoozed"),
      snoozedUntil: "2099-01-01T00:00:00.000Z",
    },
    presentThreadShell(local, { ...v2ThreadShell, id: ThreadId.make("idle") }),
  ];
  const { inboxWorkAtom } = makeNeedsYouAtoms(Atom.make(threads));
  const registry = AtomRegistry.make();
  try {
    const groups = registry.get(inboxWorkAtom);
    expect(groups.map(({ items }) => items.map((item) => item.status))).toEqual([
      ["Question"],
      ["Run failed"],
      ["2 subagents"],
      ["Pull request"],
    ]);
    expect(groups[0]?.items[0]?.inInbox).toBe(true);
    expect(groups[3]?.items[0]?.links).toEqual([
      { url: pr.url, label: "team/project#7 · Checks pending" },
    ]);
  } finally {
    registry.dispose();
  }
});
