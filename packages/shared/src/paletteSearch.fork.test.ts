import { describe, expect, it } from "vite-plus/test";

import {
  compareThreadsByRecentAccess,
  recordThreadOpen,
  threadLastAccessedAt,
  type ThreadSearchSubject,
} from "./paletteSearch.ts";

const NOW = Date.UTC(2026, 3, 15, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function thread(
  title: string,
  extra: Partial<Omit<ThreadSearchSubject, "title">> = {},
): ThreadSearchSubject {
  return {
    title,
    activityAt: NOW - DAY,
    ...extra,
  };
}

describe("paletteSearch (fork)", () => {
  it("keeps advancing openedAt across repeated 9-minute reopens and increments score after 10 minutes since scoredAt", () => {
    const first = recordThreadOpen(null, NOW, "  Upl ");
    const reopened = recordThreadOpen(first, NOW + 60_000, "uploadthing");
    const atNineMin = recordThreadOpen(reopened, NOW + 9 * 60_000, undefined);
    expect(atNineMin.openedAt).toBe(NOW + 9 * 60_000);
    expect(atNineMin.scoredAt).toBe(NOW);
    expect(atNineMin.score).toBe(1);

    const atTenMin = recordThreadOpen(atNineMin, NOW + 10 * 60_000, undefined);
    expect(atTenMin.openedAt).toBe(NOW + 10 * 60_000);
    expect(atTenMin.scoredAt).toBeUndefined();
    expect(atTenMin.score).toBeGreaterThan(1.9);
  });

  it("sorts recent threads descending by last access and keeps unopened background threads below them", () => {
    const openedLatest = thread("Opened latest", {
      activityAt: NOW - 5 * DAY,
      userAuthoredAt: NOW - 5 * DAY,
      opens: { openedAt: NOW - 1_000, score: 1, picks: [] },
    });
    const writtenRecently = thread("Written recently", {
      activityAt: NOW - 2_000,
      userAuthoredAt: NOW - 2_000,
      opens: { openedAt: NOW - 10_000, score: 1, picks: [] },
    });
    const openedEarlier = thread("Opened earlier", {
      activityAt: NOW - 10 * DAY,
      userAuthoredAt: NOW - 10 * DAY,
      opens: { openedAt: NOW - 5_000, score: 1, picks: [] },
    });
    const unopenedCron = thread("Unopened cron", {
      activityAt: NOW,
      userAuthoredAt: null,
      opens: null,
    });
    const olderUnopened = thread("Older unopened", {
      activityAt: NOW - DAY,
      userAuthoredAt: null,
      opens: null,
    });
    expect(threadLastAccessedAt(unopenedCron)).toBeNull();
    expect(
      [olderUnopened, openedEarlier, unopenedCron, writtenRecently, openedLatest]
        .toSorted(compareThreadsByRecentAccess)
        .map((item) => item.title),
    ).toEqual([
      "Opened latest",
      "Written recently",
      "Opened earlier",
      "Unopened cron",
      "Older unopened",
    ]);
  });
});
