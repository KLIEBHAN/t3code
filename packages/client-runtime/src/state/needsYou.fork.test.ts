import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import {
  combineWorkGroups,
  deviceUpdateRows,
  deviceUpdateStatusBadge,
  EMPTY_WORK_FILTER,
  filterWorkGroups,
  forkUpdateActionState,
  inboxRows,
  isWorkFilterActive,
  makeNeedsYouAtoms,
  needsYouTabSummary,
  NO_OPEN_ROW,
  normalizeWorkFilter,
  profileExpiryRemainingRatio,
  resolveActiveInboxKey,
  stepInboxRowKey,
  visibleWorkProjects,
  workFilterOptions,
} from "./needsYou.ts";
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

it("formats iOS provisioning profile expiry tones and gates update actions by scope and busy state", () => {
  const now = Date.parse("2026-12-28T18:00:00Z");
  const commit = "a".repeat(40);
  const next = "b".repeat(40);
  const report = {
    reportedAt: "2026-12-28T18:00:00Z",
    mac: {
      installed: { commit, version: "0.1.19", pullRequests: [126] },
      staged: { commit: next, version: "0.1.19", pullRequests: [127, 126] },
    },
    iphone: {
      installed: {
        commit,
        version: "2.6.3",
        pullRequests: [126],
        profileExpiresAt: "2026-12-29T12:00:00Z",
      },
      staged: {
        commit,
        version: "2.6.3",
        pullRequests: [126],
        profileExpiresAt: "2027-01-04T18:00:00Z",
      },
    },
    control: {
      availableActions: ["check", "install_mac", "install_iphone"] as const,
      activeAction: null,
      activeDetail: null,
      lastResult: null,
    },
  };

  const rows = deviceUpdateRows(report, now);
  expect(rows[0]?.profileExpiry).toBeNull();
  expect(rows[1]?.profileExpiry).toEqual({
    label: "Profile expires in 18h",
    tone: "warning",
    expiresAt: "2026-12-29T12:00:00Z",
  });
  expect(rows[1]?.stagedRenewsProfile).toBe(true);

  const expired = deviceUpdateRows(report, Date.parse("2026-12-29T18:00:00Z"));
  expect(expired[1]?.profileExpiry?.tone).toBe("expired");

  expect(forkUpdateActionState(report, false)).toMatchObject({
    canCheck: false,
    canInstallMac: false,
    canInstallIphone: false,
  });
  expect(forkUpdateActionState(report, true)).toMatchObject({
    canCheck: true,
    canInstallMac: true,
    canInstallIphone: true,
  });
  const legacyReport = { reportedAt: report.reportedAt, mac: report.mac, iphone: report.iphone };
  expect(forkUpdateActionState(legacyReport, true, false)).toMatchObject({
    canCheck: false,
    canInstallMac: false,
    canInstallIphone: false,
  });
  expect(forkUpdateActionState(null, true, false)).toMatchObject({
    canCheck: false,
    canInstallMac: false,
    canInstallIphone: false,
  });
  expect(forkUpdateActionState(null, true, true)).toMatchObject({
    canCheck: true,
    canInstallMac: false,
    canInstallIphone: false,
  });
  expect(
    forkUpdateActionState(
      {
        ...report,
        control: { ...report.control, activeAction: "check", activeDetail: "Checking…" },
      },
      true,
    ),
  ).toMatchObject({
    canCheck: false,
    canInstallMac: false,
    canInstallIphone: false,
    activeAction: "check",
  });
});

it("exposes snoozed threads, direct stop/retry metadata, and filters work by status, machine, and project", () => {
  const remote = EnvironmentId.make("remote");
  const projA = ProjectId.make("project-a");
  const projB = ProjectId.make("project-b");
  const running = presentThreadShell(local, {
    ...v2ThreadShell,
    id: ThreadId.make("run-1"),
    projectId: projA,
    latestRunId: RunId.make("r-1"),
    status: "running",
  });
  const failed = presentThreadShell(remote, {
    ...v2ThreadShell,
    id: ThreadId.make("fail-1"),
    projectId: projB,
    latestRunId: RunId.make("r-2"),
    status: "failed",
  });
  const limited = presentThreadShell(remote, {
    ...v2ThreadShell,
    id: ThreadId.make("limit-1"),
    projectId: projB,
    latestRunId: RunId.make("r-3"),
    status: "failed",
    lastErrorClass: "usage_limit",
  });
  const snoozed = {
    ...presentThreadShell(local, {
      ...v2ThreadShell,
      id: ThreadId.make("snz-1"),
      projectId: projA,
    }),
    snoozedUntil: "2099-01-01T00:00:00.000Z",
  };

  const { inboxWorkAtom, snoozedThreadsAtom } = makeNeedsYouAtoms(
    Atom.make([running, failed, limited, snoozed]),
  );
  const registry = AtomRegistry.make();
  try {
    const activeGroups = registry.get(inboxWorkAtom);
    const snoozedThreads = registry.get(snoozedThreadsAtom);
    expect(snoozedThreads.map((thread) => thread.id)).toEqual([snoozed.id]);

    const combined = combineWorkGroups(activeGroups, snoozedThreads);
    expect(combined.map((group) => group.kind)).toEqual(["failed", "running", "snoozed"]);
    expect(combined[0]?.items.map((item) => [item.thread.id, item.retryRunId])).toEqual([
      [failed.id, null],
      [limited.id, RunId.make("r-3")],
    ]);
    expect(combined[1]?.items[0]?.canStop).toBe(true);
    expect(combined[2]?.items[0]?.snoozedUntil).toBe("2099-01-01T00:00:00.000Z");

    const configs = new Map([
      [local, { environment: { label: "Mac mini" } } as never],
      [remote, { environment: { label: "MacBook" } } as never],
    ]);
    const options = workFilterOptions(
      combined,
      [
        { environmentId: local, id: projA, title: "t3code" },
        { environmentId: remote, id: projB, title: "tatex" },
      ],
      configs,
    );
    expect(options.totalCount).toBe(4);
    expect(options.hosts.map((host) => host.label)).toEqual(["Mac mini", "MacBook"]);
    expect(options.projects.map((project) => project.title)).toEqual(["t3code", "tatex"]);

    expect(
      normalizeWorkFilter(
        {
          kind: "pull_request",
          environmentId: EnvironmentId.make("missing"),
          projectKey: "stale",
        },
        options,
      ),
    ).toEqual(EMPTY_WORK_FILTER);
    expect(
      normalizeWorkFilter(
        {
          kind: "failed",
          environmentId: remote,
          projectKey: options.projects[0]!.key,
        },
        options,
      ),
    ).toEqual({ kind: "failed", environmentId: remote, projectKey: null });
    expect(isWorkFilterActive(EMPTY_WORK_FILTER)).toBe(false);
    expect(visibleWorkProjects(options, { environmentId: remote }).map((p) => p.title)).toEqual([
      "tatex",
    ]);

    expect(
      filterWorkGroups(combined, { ...EMPTY_WORK_FILTER, kind: "snoozed" }).map((g) => g.kind),
    ).toEqual(["snoozed"]);
    expect(
      filterWorkGroups(combined, { ...EMPTY_WORK_FILTER, environmentId: remote }).flatMap((g) =>
        g.items.map((item) => item.thread.id),
      ),
    ).toEqual([failed.id, limited.id]);
    expect(
      filterWorkGroups(combined, {
        ...EMPTY_WORK_FILTER,
        projectKey: options.projects[0]!.key,
      }).flatMap((g) => g.items.map((item) => item.thread.id)),
    ).toEqual([running.id, snoozed.id]);

    expect(needsYouTabSummary(2, 3, combined)).toEqual({
      inboxWaiting: 2,
      inboxFinished: 3,
      workFailed: 2,
      workTotal: 4,
    });
  } finally {
    registry.dispose();
  }
});

it("resolves active selection, keyboard stepping, profile expiry ratio, and device status badges", () => {
  const keys = ["waiting:a", "waiting:b", "finished:c"];
  expect(resolveActiveInboxKey(keys, undefined)).toBe("waiting:a");
  expect(resolveActiveInboxKey(keys, "waiting:b")).toBe("waiting:b");
  expect(resolveActiveInboxKey(keys, "missing")).toBe("waiting:a");
  expect(resolveActiveInboxKey([], "waiting:a")).toBeNull();

  expect(stepInboxRowKey(keys, "waiting:a", 1)).toBe("waiting:b");
  expect(stepInboxRowKey(keys, "waiting:a", -1)).toBe("waiting:a");
  expect(stepInboxRowKey(keys, "finished:c", 1)).toBe("finished:c");
  expect(stepInboxRowKey(keys, null, 1)).toBe("waiting:a");
  expect(stepInboxRowKey(keys, null, -1)).toBe("finished:c");
  expect(stepInboxRowKey([], null, 1)).toBeNull();

  const now = Date.parse("2026-12-28T18:00:00Z");
  expect(profileExpiryRemainingRatio("2027-01-04T18:00:00Z", now)).toBe(1);
  expect(profileExpiryRemainingRatio("2026-12-28T18:00:00Z", now)).toBe(0);
  expect(profileExpiryRemainingRatio("2026-12-27T18:00:00Z", now)).toBe(0);
  expect(profileExpiryRemainingRatio("2027-01-01T06:00:00Z", now)).toBeCloseTo(0.5, 4);
  expect(profileExpiryRemainingRatio(undefined, now)).toBeNull();

  const commit = "a".repeat(40);
  const rows = deviceUpdateRows(
    {
      reportedAt: "2026-12-28T18:00:00Z",
      mac: { installed: { commit, version: "0.1.19", pullRequests: [130] }, staged: null },
      iphone: {
        installed: {
          commit,
          version: "2.6.3",
          pullRequests: [130],
          profileExpiresAt: "2026-12-29T12:00:00Z",
        },
        staged: null,
      },
    },
    now,
  );
  expect(deviceUpdateStatusBadge(rows[0]!)).toEqual({ label: "Up to date", tone: "success" });
  expect(deviceUpdateStatusBadge(rows[1]!)).toEqual({
    label: "Profile expires in 18h",
    tone: "warning",
  });
});
