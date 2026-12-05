import { describe, expect, it } from "vite-plus/test";

import { buildRootGroups } from "./CommandPalette.logic";

describe("buildRootGroups", () => {
  it("lists Recent Threads ahead of Actions when recent threads exist", () => {
    const action = {
      kind: "action" as const,
      value: "action:settings",
      searchTerms: ["settings"],
      title: "Open settings",
      icon: null,
      run: async () => undefined,
    };
    const recent = {
      kind: "action" as const,
      value: "thread:local:1",
      searchTerms: ["Recent work"],
      title: "Recent work",
      icon: null,
      run: async () => undefined,
    };
    expect(
      buildRootGroups({ actionItems: [action], recentThreadItems: [recent] }).map(
        (group) => group.value,
      ),
    ).toEqual(["recent-threads", "actions"]);
    expect(
      buildRootGroups({ actionItems: [action], recentThreadItems: [] }).map((group) => group.value),
    ).toEqual(["actions"]);
  });
});
