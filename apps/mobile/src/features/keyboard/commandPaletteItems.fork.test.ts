import { describe, expect, it } from "vite-plus/test";

import { filterCommandPaletteItems, type CommandPaletteItem } from "./commandPaletteItems";

const NOW = Date.UTC(2026, 9, 23);

function item(
  key: string,
  title: string,
  kind: CommandPaletteItem["kind"],
  searchTerms: string[] = [],
): CommandPaletteItem {
  return {
    key,
    title,
    kind,
    searchTerms,
    ...(kind === "thread" ? { threadSearch: { title, activityAt: NOW } } : {}),
    run: () => {},
  };
}

const items = [
  item("new", "New thread in…", "action", ["project", "create"]),
  item("settings", "Settings", "action"),
  item("siva:one", "Fix webhook retry", "thread", ["siva", "api", "fix/webhook"]),
  item("mac:one", "Add iPad palette", "thread", ["mac", "t3code"]),
];

const keys = (list: readonly CommandPaletteItem[]) => list.map((entry) => entry.key);

describe("filterCommandPaletteItems (fork)", () => {
  it("shows recent threads ahead of actions on an empty query and actions only for >", () => {
    expect(keys(filterCommandPaletteItems(items, "", [], NOW))).toEqual([
      "siva:one",
      "mac:one",
      "new",
      "settings",
    ]);
    expect(keys(filterCommandPaletteItems(items, ">", [], NOW))).toEqual(["new", "settings"]);
  });
});
