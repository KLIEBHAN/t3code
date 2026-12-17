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

it("shows recent threads on empty search focus and opens the clicked thread", async () => {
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
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const search = screen.getByRole("combobox", { name: "Search threads" });
  const results = screen.getByRole("listbox", { name: "Thread search results" });
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${active.id}`);
  });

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

  await userEvent.fill(search, "search-");
  await expect.element(results.getByRole("option")).toHaveLength(3);

  // Clearing the query puts it ahead of the threads in the same keyboard order.
  await userEvent.keyboard("{Escape}");
  const history = screen.getByRole("listbox", { name: "Recent searches" });
  await expect.element(history.getByRole("option")).toHaveLength(1);
  await expect.element(recentList.getByRole("option")).toHaveLength(2);
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  const firstThread = recentList.getByRole("option").nth(0);
  await expect.element(search).toHaveAttribute("aria-activedescendant", firstThread.element().id);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${active.id}`);
  });
  await expect.element(recentList).not.toBeInTheDocument();
  await expect.element(history).not.toBeInTheDocument();
});
