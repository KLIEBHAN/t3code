import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { buildThreadListItems } from "@t3tools/client-runtime/state/thread-list";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import { recentThreadListLayout } from "./threadListV2";

const environmentId = EnvironmentId.make("environment-1");
const NOW = "2026-06-02T00:00:00.000Z";

function makeThread(
  input: Partial<EnvironmentThreadShell> & Pick<EnvironmentThreadShell, "id" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    environmentId,
    ...input,
  });
}

describe("empty active search shows recent threads by last access", () => {
  it("sorts threads descending by last access and omits the selected thread", () => {
    const threads = [
      makeThread({
        id: ThreadId.make("older"),
        title: "Older",
        opens: { openedAt: Date.parse("2026-03-01T10:00:00.000Z"), score: 1, picks: [] },
      }),
      makeThread({
        id: ThreadId.make("newer"),
        title: "Newer",
        opens: { openedAt: Date.parse("2026-03-01T11:00:00.000Z"), score: 1, picks: [] },
      }),
      makeThread({
        id: ThreadId.make("authored"),
        title: "Authored",
        latestUserAuthoredMessageAt: "2026-03-01T10:30:00.000Z",
        opens: null,
        settledOverride: "settled",
      }),
      makeThread({
        id: ThreadId.make("selected"),
        title: "Selected",
        opens: { openedAt: Date.parse("2026-03-01T12:00:00.000Z"), score: 1, picks: [] },
      }),
      makeThread({
        id: ThreadId.make("unopened-cron"),
        title: "Unopened cron",
        createdAt: "2026-03-01T11:30:00.000Z",
        updatedAt: "2026-03-01T11:30:00.000Z",
        latestUserAuthoredMessageAt: null,
        opens: null,
      }),
    ];
    const input = {
      threads,
      environmentId: null,
      searchQuery: "",
      searchActive: true,
      selectedThreadKey: `${environmentId}:selected`,
      now: NOW,
    };
    const layout = recentThreadListLayout(input, 0);
    expect(layout?.items.map((item) => item.thread.id)).toEqual([
      "newer",
      "authored",
      "older",
      "unopened-cron",
    ]);
    expect(layout?.items[1]?.variant).toBe("slim");
    expect(layout?.settledShelfHeaderIndex).toBeNull();
    expect(recentThreadListLayout({ ...input, searchActive: false }, 0)).toBeNull();
    expect(recentThreadListLayout({ ...input, searchQuery: "Older" }, 0)).toBeNull();
  });

  it("falls back to the normal list when the only thread in scope is already selected", () => {
    const projectA = ProjectId.make("project-a");
    const projectB = ProjectId.make("project-b");
    const sole = makeThread({
      id: ThreadId.make("sole"),
      projectId: projectA,
      title: "Sole thread",
      opens: { openedAt: Date.parse("2026-03-01T12:00:00.000Z"), score: 1, picks: [] },
    });
    const otherProject = makeThread({
      id: ThreadId.make("other-project"),
      projectId: projectB,
      title: "Other project thread",
      opens: { openedAt: Date.parse("2026-03-01T11:00:00.000Z"), score: 1, picks: [] },
    });
    const projectRefs = [{ environmentId, projectId: projectA }];
    const input = {
      threads: [sole, otherProject],
      environmentId: null,
      projectRefs,
      searchQuery: "",
      searchActive: true,
      selectedThreadKey: `${environmentId}:sole`,
      now: NOW,
      unloadedSettledCount: 5,
    };
    const recent = recentThreadListLayout(input, 0);
    expect(recent).toBeNull();
    expect(
      recentThreadListLayout({ ...input, projectRefs: null }, 0)?.items.map(
        (item) => item.thread.id,
      ),
    ).toEqual(["other-project"]);
    const layout = recent ?? buildThreadListItems(input);
    expect(layout.items.map((item) => item.thread.id)).toEqual(["sole"]);
    expect(layout.hiddenSettledCount).toBe(5);
  });
});
