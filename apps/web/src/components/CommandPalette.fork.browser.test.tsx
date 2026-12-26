import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { claimThreadOpen } from "@t3tools/client-runtime/state/thread-search";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { environmentThreadShells } from "../state/threads";
import { makeThreadFixture } from "../test-fixtures";
import type { Thread } from "../types";
import { CommandPalette } from "./CommandPaletteHost";

async function renderPalette(threads: ReadonlyArray<Thread>, active?: Thread) {
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  const root = createRootRoute({ component: () => <CommandPalette>{null}</CommandPalette> });
  const thread = createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" });
  const router = createRouter({
    routeTree: root.addChildren([thread]),
    history: createMemoryHistory({
      initialEntries: [active ? `/${active.environmentId}/${active.id}` : "/"],
    }),
    disableGlobalCatchBoundary: true,
  });
  await router.load();
  const initialValues = [
    Atom.initialValue(environmentThreadShells.visibleThreadShellsAtom, threads),
    ...threads.map((item) =>
      Atom.initialValue(
        environmentThreadShells.quietThreadShellAtom(scopeThreadRef(item.environmentId, item.id)),
        item,
      ),
    ),
  ];
  const registry = AtomRegistry.make({ initialValues });
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  // The palette subscribes only when it opens. Keep these fixtures alive until then.
  for (const [atom] of initialValues) registry.mount<unknown>(atom);
  stack.use(
    await render(
      <RegistryContext value={registry}>
        <RouterProvider router={router} />
      </RegistryContext>,
      { router: false },
    ),
  );
  return stack.move();
}

describe("CommandPalette recent threads (fork)", () => {
  it("shows Recent Threads first sorted descending by last access when opened with an empty query", async () => {
    const environmentId = EnvironmentId.make("local");
    const older = makeThreadFixture({
      environmentId,
      id: ThreadId.make("older-opened"),
      title: "Older opened thread",
      opens: { openedAt: Date.parse("2026-03-01T10:00:00.000Z"), score: 1, picks: [] },
    });
    const newer = makeThreadFixture({
      environmentId,
      id: ThreadId.make("newer-opened"),
      title: "Newer opened thread",
      opens: { openedAt: Date.parse("2026-03-01T11:00:00.000Z"), score: 1, picks: [] },
    });
    const current = makeThreadFixture({
      environmentId,
      id: ThreadId.make("current-thread"),
      title: "Current thread",
      opens: { openedAt: Date.parse("2026-03-01T12:00:00.000Z"), score: 1, picks: [] },
    });
    await using _screen = await renderPalette([older, newer, current], current);

    openCommandPalette({});
    await expect.element(page.getByRole("option").nth(0)).toMatchTextContent("Newer opened thread");
    await expect.element(page.getByRole("option").nth(1)).toMatchTextContent("Older opened thread");
  });

  it("reorders recent threads in an open palette immediately after a local open without a shell echo", async () => {
    const environmentId = EnvironmentId.make("local");
    const olderThread = makeThreadFixture({
      environmentId,
      id: ThreadId.make("recent-local-older"),
      title: "Older open",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      latestUserMessageAt: "2026-03-01T00:00:00.000Z",
      opens: { openedAt: Date.parse("2026-03-02T00:00:00.000Z"), score: 1, picks: [] },
    });
    const newerThread = makeThreadFixture({
      environmentId,
      id: ThreadId.make("recent-local-newer"),
      title: "Newer open",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      latestUserMessageAt: "2026-03-01T00:00:00.000Z",
      opens: { openedAt: Date.parse("2026-03-03T00:00:00.000Z"), score: 1, picks: [] },
    });
    await using _screen = await renderPalette([olderThread, newerThread]);

    openCommandPalette({});
    await expect.element(page.getByRole("option", { name: /Newer open/ })).toBeVisible();
    const order = () =>
      Array.from(document.querySelectorAll('[role="option"]'))
        .map((el) => el.textContent ?? "")
        .filter((text) => text.includes("Older open") || text.includes("Newer open"))
        .map((text) => (text.includes("Older open") ? "Older open" : "Newer open"));
    expect(order()).toEqual(["Newer open", "Older open"]);

    await act(() => {
      claimThreadOpen(environmentId, olderThread.id, Date.parse("2026-03-04T00:00:00.000Z"));
    });
    await vi.waitFor(() => expect(order()).toEqual(["Older open", "Newer open"]));
  });
});
