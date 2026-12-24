import { claimThreadOpen } from "@t3tools/client-runtime/state/thread-search";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { makeThreadFixture } from "../test-fixtures";
import type { Project, Thread } from "../types";
import { CommandPalette } from "./CommandPalette";

const entities = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  threads: [] as ReadonlyArray<Thread>,
  activeThread: undefined as Thread | undefined,
  handleNewThread: vi.fn(async () => undefined),
}));
vi.mock("../state/server", async (original) => {
  const actual = await original<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const { THREAD_JUMP_KEYBINDING_COMMANDS } = await import("@t3tools/contracts/keybindings");
  const jumpBindings = compileResolvedKeybindingsConfig(
    THREAD_JUMP_KEYBINDING_COMMANDS.map((command, index) => ({
      key: `mod+${index + 1}`,
      command,
    })),
  );
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(jumpBindings) };
});
vi.mock("../hooks/useHandleNewThread", async (original) => {
  const actual = await original<typeof import("../hooks/useHandleNewThread")>();
  return {
    ...actual,
    useHandleNewThread: () => ({
      ...actual.useHandleNewThread(),
      activeThread: entities.activeThread,
      handleNewThread: entities.handleNewThread,
    }),
  };
});
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => entities.projects,
  usePaletteThreadShells: () => entities.threads,
}));

function setup(state: Partial<typeof entities> = {}) {
  removeLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY);
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  entities.projects = state.projects ?? [];
  entities.threads = state.threads ?? [];
  entities.activeThread = state.activeThread;
  entities.handleNewThread.mockClear();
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
    setup({ threads: [older, newer, current], activeThread: current });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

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
    setup({ threads: [olderThread, newerThread] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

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
