import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListV2Items, hasRecentThreadsForEmptySearch } from "./threadListV2";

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
    const layout = buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      searchActive: true,
      selectedThreadKey: `${environmentId}:selected`,
      now: NOW,
    });
    expect(layout.items.map((item) => item.thread.id)).toEqual(["newer", "older", "unopened-cron"]);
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
    expect(
      hasRecentThreadsForEmptySearch({
        threads: [sole, otherProject],
        environmentId: null,
        projectRefs,
        selectedThreadKey: `${environmentId}:sole`,
      }),
    ).toBe(false);
    expect(
      hasRecentThreadsForEmptySearch({
        threads: [sole, otherProject],
        environmentId: null,
        projectRefs: null,
        selectedThreadKey: `${environmentId}:sole`,
      }),
    ).toBe(true);
    const layout = buildThreadListV2Items({
      threads: [sole, otherProject],
      environmentId: null,
      projectRefs,
      searchQuery: "",
      searchActive: true,
      selectedThreadKey: `${environmentId}:sole`,
      now: NOW,
    });
    expect(layout.items.map((item) => item.thread.id)).toEqual(["sole"]);
  });
});
