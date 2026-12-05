import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import * as primaryAuth from "~/environments/primary/auth";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/components/ThreadRouteView", () => ({ ThreadRouteView: () => null }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("shows recent threads on empty search focus and keeps typed search results after opening a result", async () => {
  const older = {
    ...threadWithHistory("search-first", 1),
    opens: { openedAt: Date.parse("2026-03-01T10:00:00.000Z"), score: 1, picks: [] },
  };
  const newer = {
    ...threadWithHistory("search-newer", 1),
    opens: { openedAt: Date.parse("2026-03-01T11:00:00.000Z"), score: 1, picks: [] },
  };
  const active = {
    ...threadWithHistory("search-second", 1),
    opens: { openedAt: Date.parse("2026-03-01T12:00:00.000Z"), score: 1, picks: [] },
  };
  using _environment = installFakeEnvironment([older, newer, active]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _auth = vi
    .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
    .mockResolvedValue({ status: "authenticated" });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${active.id}`] }),
  );
  await router.load();
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const search = screen.getByRole("combobox", { name: "Search threads" });
  const results = screen.getByRole("listbox", { name: "Thread search results" });
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${active.id}`);
  });

  // Focusing empty search immediately displays Recent Threads sorted descending by last access.
  await search.click();
  const recentList = screen.getByRole("listbox", { name: "Recent Threads" });
  await expect.element(recentList.getByRole("option")).toHaveLength(2);
  await expect.element(recentList.getByRole("option").nth(0)).toMatchTextContent(newer.title);
  await expect.element(recentList.getByRole("option").nth(1)).toMatchTextContent(older.title);

  await recentList.getByRole("option").nth(0).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${newer.id}`);
  });
  await expect.element(recentList).not.toBeInTheDocument();

  // Typing a query switches to search results and keeps the query after opening a result.
  await userEvent.fill(search, "search-");
  await expect.element(results.getByRole("option")).toHaveLength(3);

  await results.getByRole("option", { name: new RegExp(older.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${older.id}`);
  });
  await expect.element(search).toHaveValue("search-");
  await expect.element(results.getByRole("option")).toHaveLength(3);

  await userEvent.fill(search, "no matching thread");
  await search.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  const recent = screen.getByRole("button", { name: "Recent searches" });
  await recent.click();
  await expect
    .element(page.getByRole("menuitem", { name: "no matching thread", exact: true }))
    .toBeVisible();
  await page.getByRole("menuitem", { name: "search-", exact: true }).click();
  await expect.element(search).toHaveValue("search-");
  await expect.element(search).toHaveFocus();
  await expect.element(results.getByRole("option")).toHaveLength(3);
  await screen.getByRole("button", { name: "Clear thread search" }).click();
  await recent.click();
  await expect
    .element(page.getByRole("menuitem", { name: "search-", exact: true }))
    .toHaveLength(1);
  await page.getByRole("menuitem", { name: "search-", exact: true }).click();
  await recent.click();
  await page.getByRole("menuitem", { name: "Clear search history" }).click();
  await expect.element(search).toHaveValue("");
  await search.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(recent).not.toBeInTheDocument();

  const storageKey = "t3code:thread-search-history:v1";
  localStorage.setItem(
    storageKey,
    JSON.stringify({ state: { queries: ["other tab"] }, version: 0 }),
  );
  await userEvent.fill(search, "current tab");
  await userEvent.keyboard("{Escape}");
  await recent.click();
  await expect
    .element(page.getByRole("menuitem", { name: "other tab", exact: true }))
    .toBeVisible();
  await page.getByRole("menuitem", { name: "current tab", exact: true }).click();
  localStorage.removeItem(storageKey);
  window.dispatchEvent(new StorageEvent("storage", { key: storageKey, storageArea: localStorage }));
  await expect.element(recent).not.toBeInTheDocument();

  const setItem = Storage.prototype.setItem;
  using _quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === storageKey) throw new DOMException("Storage is full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
  await userEvent.fill(search, "search-");
  await results.getByRole("option", { name: new RegExp(active.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${active.id}`);
  });
  await userEvent.fill(search, "session only");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await recent.click();
  await expect.element(page.getByRole("menuitem", { name: "search-", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: "session only", exact: true }))
    .toBeVisible();
  await page.getByRole("menuitem", { name: "Clear search history" }).click();
  await expect.element(recent).not.toBeInTheDocument();
});
