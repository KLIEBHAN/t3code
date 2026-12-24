import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";

import { getRecentSidebarThreads } from "./Sidebar.logic";

describe("getRecentSidebarThreads", () => {
  it("orders threads descending by last access, excludes the active thread, and keeps unopened threads below", () => {
    const env = EnvironmentId.make("environment-recent");
    const make = (
      id: string,
      overrides: Partial<{
        createdAt: string;
        updatedAt: string;
        latestUserAuthoredMessageAt: string | null;
        opens: { openedAt: number; score: number; picks: [] } | null;
      }> = {},
    ) => ({
      environmentId: env,
      id: ThreadId.make(id),
      title: id,
      branch: null,
      createdAt: overrides.createdAt ?? "2026-03-01T00:00:00.000Z",
      updatedAt: overrides.updatedAt ?? "2026-03-01T00:00:00.000Z",
      latestUserMessageAt: null,
      latestUserAuthoredMessageAt: overrides.latestUserAuthoredMessageAt ?? null,
      opens: overrides.opens ?? null,
    });
    const active = make("active", {
      opens: { openedAt: Date.parse("2026-03-10T12:00:00.000Z"), score: 1, picks: [] },
    });
    const latestOpened = make("latest-opened", {
      opens: { openedAt: Date.parse("2026-03-10T11:00:00.000Z"), score: 1, picks: [] },
    });
    const earlierOpened = make("earlier-opened", {
      opens: { openedAt: Date.parse("2026-03-10T10:00:00.000Z"), score: 1, picks: [] },
    });
    const unopenedCron = make("unopened-cron", {
      createdAt: "2026-03-10T11:30:00.000Z",
      updatedAt: "2026-03-10T11:30:00.000Z",
      latestUserAuthoredMessageAt: null,
      opens: null,
    });
    const recent = getRecentSidebarThreads(
      [unopenedCron, earlierOpened, active, latestOpened],
      scopedThreadKey(scopeThreadRef(env, active.id)),
    );
    expect(recent.map((thread) => thread.id)).toEqual([
      "latest-opened",
      "earlier-opened",
      "unopened-cron",
    ]);
  });
});
