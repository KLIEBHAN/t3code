// oxlint-disable t3code/no-mock-soup-in-tests -- renders the whole app on the fake connection, like the allowlisted Sidebar.search.browser.test.tsx
import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { armFreshSession, disarmFreshSession } from "~/components/chat/freshSessionArms";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import * as primaryAuth from "~/environments/primary/auth";
import { questionAttachmentDraftId } from "~/questionAttachments";
import { getRouter } from "~/router";
import {
  answerRpc,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/components/ThreadRouteView", () => ({
  ThreadRouteView: () => null,
  useOpenThreadFamily: () => undefined,
}));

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

it("answers another thread's question from the Needs you list and keeps it after a failure", async () => {
  const asked = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const requestId = RuntimeRequestId.make("needs-you-request");
  const nodeId = NodeId.make("needs-you-node");
  const history = threadWithHistory("needs-you-asking", 1);
  const asking = {
    ...history,
    items: [
      ...history.items,
      {
        id: TurnItemId.make("needs-you-item"),
        threadId: history.id,
        runId: history.runs[0]!.id,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status: "waiting" as const,
        title: null,
        startedAt: asked,
        completedAt: null,
        updatedAt: asked,
        type: "user_input_request" as const,
        requestId,
        responseMode: "message" as const,
        questions: [
          {
            id: "0",
            header: "Release",
            question: "When should it go out?",
            options: [
              { label: "Today", description: "Users get it now." },
              { label: "Monday", description: "Monday" },
            ],
          },
          { id: "1", header: "Tester", question: "Who tests it?", options: [] },
        ],
      },
    ],
    runtimeRequests: [
      {
        id: requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input" as const,
        status: "pending" as const,
        responseCapability: { type: "message" as const },
        createdAt: asked,
        resolvedAt: null,
      },
    ],
    pendingRuntimeRequest: {
      id: requestId,
      kind: "user_input" as const,
      createdAt: asked,
      blocking: false,
    },
  };
  const active = threadWithHistory("needs-you-open", 1);
  using _environment = installFakeEnvironment([asking, active], {
    holdCommand: (command) => command.type === "runtime-request.respond",
    settings: { promptSuggestionsEnabled: true },
  });
  using _completion = answerRpc(WS_METHODS.serverCompleteDraft, ({ draft }: { draft: string }) =>
    Effect.succeed(
      draft === "Ada"
        ? { completion: " Lovelace", completions: [" Lovelace"] }
        : { completion: null, completions: [] },
    ),
  );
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

  await screen.getByRole("button", { name: "1 thread needs you" }).click();
  const dialog = page.getByRole("dialog", { name: "Needs you" });
  const send = dialog.getByRole("button", { name: "Send answer" });
  await dialog.getByText("Monday", { exact: true }).dblClick();
  await expect.element(send).toBeDisabled();
  const answer = dialog.getByRole("textbox", { name: "Answer", exact: true });
  await answer.fill("Ada");
  await expect.element(dialog.getByText("Lovelace", { exact: true })).toBeInTheDocument();
  await userEvent.keyboard("{Tab}");
  await expect.element(answer).toHaveValue("Ada Lovelace");
  await expect.element(send).toBeEnabled();

  // Undo reopens a thread but cannot recover a dismissed question.
  await dialog.getByRole("button", { name: "Settle thread" }).click();
  const warning = page.getByRole("alertdialog");
  await expect.element(warning).toMatchTextContent("cannot restore the questions");
  await warning.getByRole("button", { name: "Cancel" }).click();
  await expect.element(answer).toHaveValue("Ada Lovelace");
  expect(dispatchedCommands().some((command) => command.type === "thread.settle")).toBe(false);

  // This list sends no files, so an answer with one stays with the thread's composer.
  const { addFiles, clearDraftThread } = useComposerDraftStore.getState();
  const questionDraft = questionAttachmentDraftId(ENVIRONMENT_ID, asking.id, requestId, "1");
  await act(() =>
    addFiles(questionDraft, [
      {
        type: "file",
        id: "needs-you-file",
        name: "plan.txt",
        mimeType: "text/plain",
        sizeBytes: 4,
        file: new File(["plan"], "plan.txt", { type: "text/plain" }),
      },
    ]),
  );
  await expect
    .element(dialog.getByText("This answer has attachments. Open the thread to send it."))
    .toBeVisible();
  await expect.element(send).toBeDisabled();
  await act(() => clearDraftThread(questionDraft));

  await dialog.getByText("Today", { exact: true }).click();
  await expect.element(send).toBeEnabled();
  await dialog.getByRole("radio", { name: "Monday" }).dblClick();
  await vi.waitFor(() =>
    expect(
      dispatchedCommands().filter((command) => command.type === "runtime-request.respond"),
    ).toEqual([
      expect.objectContaining({
        type: "runtime-request.respond",
        threadId: asking.id,
        requestId,
        answers: { "0": "Monday", "1": "Ada Lovelace" },
      }),
    ]),
  );
  await expect.element(dialog.getByRole("button", { name: "Sending…" })).toBeDisabled();

  await rejectPendingCommand("The provider for this project is disabled.");
  await expect.element(dialog.getByRole("alert")).toBeVisible();
  await expect.element(send).toBeEnabled();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${active.id}`);
  await dialog.getByRole("button", { name: "Close" }).click();
});

it("prevents a second pointer click in Needs you from approving the next thread", async () => {
  const request = (name: string): FakeThread => {
    const id = RuntimeRequestId.make(name);
    const createdAt = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
    return {
      ...threadWithHistory(name, 1),
      runtimeRequests: [
        {
          id,
          nodeId: NodeId.make(name),
          kind: "command",
          status: "pending",
          providerTurnId: null,
          nativeRequestRef: null,
          responseCapability: { type: "live", providerSessionId: ProviderSessionId.make(name) },
          createdAt,
          resolvedAt: null,
        },
      ],
      pendingRuntimeRequest: { id, kind: "command", createdAt, blocking: true },
    };
  };
  const first = request("first");
  const second = request("second");
  const active = threadWithHistory("inbox-active", 1);
  using _environment = installFakeEnvironment([first, second, active], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _auth = vi
    .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
    .mockResolvedValue({ status: "authenticated" });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${active.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await screen.getByRole("button", { name: "2 threads need you" }).click();
  const buttons = page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true });
  await expect.element(buttons).toHaveLength(2);
  // Chromium reports detail=1 on both targets when the second button moves under the pointer.
  const click = () =>
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      detail: 1,
      clientX: 240,
      clientY: 180,
    });
  const initial = click();
  const followUp = click();
  await act(() => {
    buttons.nth(0).element().dispatchEvent(initial);
    buttons.nth(1).element().dispatchEvent(followUp);
  });
  expect(followUp.defaultPrevented).toBe(true);
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((c) => c.type === "runtime-request.respond")).toEqual([
      expect.objectContaining({ threadId: first.id, decision: "accept" }),
    ]),
  );
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
});

it("lists unread finished threads in Needs you and sends a suggested and an own reply", async () => {
  const finishedAt = DateTime.makeUnsafe("2026-03-17T20:00:00.000Z");
  const finished = { ...threadWithHistory("needs-you-finished", 1), finishedAt };
  const settled = {
    ...threadWithHistory("needs-you-settled", 1),
    finishedAt,
    olderSettled: true as const,
  };
  const active = threadWithHistory("needs-you-read", 1);
  let holdSend = true;
  const options: Parameters<typeof installFakeEnvironment>[1] = {
    acceptCommands: true,
    holdCommand: (command) => holdSend && command.type === "message.dispatch",
    settings: { promptSuggestionsEnabled: true },
  };
  using _environment = installFakeEnvironment([finished, settled, active], options);
  let requests = 0;
  using _completion = answerRpc(WS_METHODS.serverCompleteDraft, () =>
    Effect.sync(() => {
      requests += 1;
      return { completion: "Ship it", completions: ["Ship it", "Add a test"] };
    }),
  );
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

  await screen.getByRole("button", { name: "Finished threads" }).click();
  const section = page.getByRole("dialog").getByRole("region", { name: "Finished" });
  const rows = section.getByRole("button", { name: /^Thread needs-you/ });
  await expect.element(rows).toHaveLength(1);
  await expect.element(rows).toMatchTextContent("GPT-5.4");
  await expect.element(rows).toHaveAttribute("aria-expanded", "true");
  await expect.element(section.getByText("Answer 0 for needs-you-finished.")).toBeVisible();
  const reply = section.getByRole("button", { name: /^Ship it/ });
  await expect.element(reply).toBeVisible();
  expect(requests).toBe(1);
  const finishedKey = scopedThreadKey({ environmentId: ENVIRONMENT_ID, threadId: finished.id });
  await act(() => armFreshSession(finishedKey));
  await expect.element(reply).not.toBeInTheDocument();
  await act(() => disarmFreshSession(finishedKey));
  // A suggested reply would still go to the thread's provider, not to the one picked in the draft.
  const finishedRef = { environmentId: ENVIRONMENT_ID, threadId: finished.id };
  const pick = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-6" };
  await expect.element(reply).toBeVisible();
  await act(() =>
    useComposerDraftStore.getState().setModelSelection(finishedRef, pick, { explicit: true }),
  );
  await expect.element(reply).not.toBeInTheDocument();
  await act(() => useComposerDraftStore.getState().clearDraftThread(finishedRef));
  // A row ignores clicks right after it opens, which may belong to the one it replaced.
  const now = Date.now;
  using _later = vi.spyOn(Date, "now").mockImplementation(() => now() + 1_000);
  await reply.click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        threadId: finished.id,
        text: "Ship it",
      }),
    ),
  );
  await expect.element(reply).toBeDisabled();

  await rejectPendingCommand("The provider for this project is disabled.");
  await expect.element(section.getByRole("alert")).toBeVisible();
  await expect.element(reply).toBeEnabled();

  // The reply is the draft of the thread's own composer, and only leaves it once sent.
  const field = section.getByRole("textbox", { name: "Reply" });
  const send = section.getByRole("button", { name: "Send reply" });
  const storedPrompt = () =>
    useComposerDraftStore.getState().getComposerDraft(finishedRef)?.prompt ?? "";
  await expect.element(send).toBeDisabled();
  await field.fill("/clear");
  await expect.element(section.getByText("Open the thread to run this command.")).toBeVisible();
  await expect.element(send).toBeDisabled();
  await field.fill("Use the other name");
  expect(storedPrompt()).toBe("Use the other name");
  // A newer completion must not take over a reply in progress.
  const newer = {
    ...threadWithHistory("needs-you-newer", 1),
    finishedAt: DateTime.makeUnsafe("2026-03-17T20:01:00.000Z"),
  };
  using _arrival = installFakeEnvironment([newer, finished, settled, active], options);
  await expect.element(page.getByRole("button", { name: "1 finished" })).toBeVisible();
  await expect.element(rows).toHaveLength(1);
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveValue("Use the other name");
  await send.click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        threadId: finished.id,
        text: "Use the other name",
      }),
    ),
  );
  // The thread can be opened now and must not offer the text again.
  expect(storedPrompt()).toBe("");
  await rejectPendingCommand("The provider for this project is disabled.");
  await expect.element(send).toBeEnabled();
  await expect.element(field).toHaveValue("Use the other name");
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${active.id}`);

  await section.getByRole("button", { name: "Open in popup" }).click();
  const popup = page.getByRole("dialog", { name: finished.title });
  const submit = popup.getByRole("button", { name: "Submit message" });
  const sends = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");
  const sentBefore = sends().length;
  await expect.element(submit).toBeEnabled();
  expect(dispatchedCommands()).not.toContainEqual(
    expect.objectContaining({ type: "thread.visit", threadId: finished.id }),
  );
  await submit.click();
  await vi.waitFor(() => expect(sends()).toHaveLength(sentBefore + 1));
  await rejectPendingCommand("The provider is unavailable.");
  await expect.element(submit).toBeEnabled();
  expect(storedPrompt()).toBe("Use the other name");
  holdSend = false;
  await submit.click();
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(page.getByRole("dialog", { name: "Needs you" })).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${active.id}`);
});
