import type {
  DraftCompletionThinking,
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { createElement, useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import type { DraftCompletionModel } from "./useDraftCompletion";

const completeDraftCalls: Array<{
  readonly input: {
    readonly draft: string;
    readonly alternatives?: number;
    readonly manual?: boolean;
    readonly fresh?: boolean;
    readonly instanceId?: string;
    readonly model?: string;
    readonly context?: {
      readonly lastUser?: string;
      readonly lastAssistant?: string;
    };
  };
  readonly resolve: (completions: ReadonlyArray<string> | null) => void;
}> = [];

let mockSettings: {
  promptSuggestionsEnabled: boolean;
  draftCompletionModel?: string;
  draftCompletionInstanceId?: string;
  draftCompletionThinking?: DraftCompletionThinking;
} = { promptSuggestionsEnabled: true };

const turnItemsByThread = new Map<
  string,
  Atom.Atom<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>
>();

function setThreadMessages(
  threadId: string,
  messages: ReadonlyArray<{
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly runId: string;
    readonly streaming?: boolean;
  }>,
) {
  const projected = messages.map((message, index) => ({
    position: index,
    item:
      message.role === "user"
        ? {
            id: `item-${index}`,
            type: "user_message",
            text: message.text,
            runId: message.runId,
          }
        : {
            id: `item-${index}`,
            type: "assistant_message",
            text: message.text,
            runId: message.runId,
            streaming: message.streaming ?? false,
          },
  })) as unknown as ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  turnItemsByThread.set(threadId, Atom.make(projected));
}

vi.mock(import("../../state/use-atom-command"), async (original) => {
  const run = (value: unknown) =>
    new Promise((resolve) => {
      const { input } = value as { input: (typeof completeDraftCalls)[number]["input"] };
      completeDraftCalls.push({
        input,
        resolve: (completions) =>
          resolve(
            completions === null
              ? { _tag: "Failure" }
              : {
                  _tag: "Success",
                  value: { completion: completions[0] ?? null, completions },
                },
          ),
      });
    });
  return { ...(await original()), useAtomCommand: (() => run) as never };
});

vi.mock(import("../../state/entities"), async (original) => {
  const mod = await original();
  return {
    ...mod,
    useServerConfigs: () =>
      new Map([["environment-1" as EnvironmentId, { settings: mockSettings }]]) as never,
  };
});

vi.mock(import("../../state/threads"), async (original) => {
  const mod = await original();
  return {
    ...mod,
    environmentThreadDetails: {
      ...mod.environmentThreadDetails,
      visibleTurnItemsAtom: (ref: ScopedThreadRef) =>
        turnItemsByThread.get(String(ref.threadId)) ??
        Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>([]),
    },
  };
});

const { useQuickReplySuggestions } = await import("./useQuickReplySuggestions");

interface ProbeProps {
  readonly threadId: string;
  readonly enabled?: boolean;
  readonly isRunning?: boolean;
  readonly hasPendingFormalRequest?: boolean;
  readonly model?: DraftCompletionModel | undefined;
  readonly fallbackSuggestion?: string | null;
  readonly onRender: (value: ReturnType<typeof useQuickReplySuggestions>) => void;
}

function Probe(props: ProbeProps) {
  const value = useQuickReplySuggestions({
    threadRef: {
      environmentId: "environment-1" as EnvironmentId,
      threadId: props.threadId as ThreadId,
    },
    enabled: props.enabled ?? true,
    isRunning: props.isRunning ?? false,
    hasPendingFormalRequest: props.hasPendingFormalRequest ?? false,
    model: props.model,
    fallbackSuggestion: props.fallbackSuggestion,
  });
  useEffect(() => props.onRender(value));
  return null;
}

function setup() {
  completeDraftCalls.length = 0;
  mockSettings = { promptSuggestionsEnabled: true };
  const probed: { current?: ReturnType<typeof useQuickReplySuggestions> } = {};
  const api = () => {
    if (probed.current === undefined) throw new Error("Probe did not render");
    return probed.current;
  };
  const element = (props: Omit<ProbeProps, "onRender">) =>
    createElement(Probe, {
      ...props,
      onRender: (value) => {
        probed.current = value;
      },
    });
  return {
    api,
    element,
    mount: (props: Omit<ProbeProps, "onRender">) => render(element(props)),
  };
}

describe("useQuickReplySuggestions", () => {
  it("fetches options for a settled turn, extracts headline, and caches across toggle", async () => {
    const { mount, api, element } = setup();
    setThreadMessages("thread-cache-1", [
      { role: "user", text: "Check the PR status", runId: "run-1" },
      { role: "assistant", text: "Checks are green. Should I merge now?", runId: "run-1" },
    ]);

    await using screen = await mount({
      threadId: "thread-cache-1",
      model: { instanceId: "pi-1", model: "cpa/cpa-small" },
    });
    expect(api().loading).toBe(true);
    expect(api().headline).toBe("Should I merge now?");
    expect(completeDraftCalls).toHaveLength(1);
    expect(completeDraftCalls[0]!.input).toEqual({
      draft: "",
      alternatives: 3,
      manual: true,
      instanceId: "pi-1",
      model: "cpa/cpa-small",
      context: {
        lastUser: "Check the PR status",
        lastAssistant: "Checks are green. Should I merge now?",
      },
    });

    await act(async () =>
      completeDraftCalls[0]!.resolve(["Yes, merge now.", "Wait for review first."]),
    );
    expect(api().loading).toBe(false);
    expect(api().options.map((option) => option.prompt)).toEqual([
      "Yes, merge now.",
      "Wait for review first.",
    ]);
    expect(api().options[0]?.recommended).toBe(true);

    // Hiding (e.g. while user types) and re-enabling restores from cache with zero new RPCs.
    await screen.rerender(
      element({
        threadId: "thread-cache-1",
        enabled: false,
        model: { instanceId: "pi-1", model: "cpa/cpa-small" },
      }),
    );
    expect(api().options).toEqual([]);
    await screen.rerender(
      element({
        threadId: "thread-cache-1",
        enabled: true,
        model: { instanceId: "pi-1", model: "cpa/cpa-small" },
      }),
    );
    expect(completeDraftCalls).toHaveLength(1);
    expect(api().loading).toBe(false);
    expect(api().options).toHaveLength(2);
  });

  it("refreshes past the cache while keeping previous options visible until fresh ones arrive", async () => {
    const { mount, api } = setup();
    setThreadMessages("thread-refresh-1", [
      { role: "assistant", text: "Ready to deploy?", runId: "run-1" },
    ]);

    await using _screen = await mount({ threadId: "thread-refresh-1" });
    await act(async () => completeDraftCalls[0]!.resolve(["Deploy now", "Hold off"]));
    expect(api().options.map((option) => option.prompt)).toEqual(["Deploy now", "Hold off"]);

    await act(async () => api().refresh());
    expect(completeDraftCalls).toHaveLength(2);
    expect(completeDraftCalls[1]!.input.fresh).toBe(true);
    expect(api().loading).toBe(true);
    expect(api().options.map((option) => option.prompt)).toEqual(["Deploy now", "Hold off"]);

    await act(async () => completeDraftCalls[1]!.resolve(["Run smoke test first"]));
    expect(api().loading).toBe(false);
    expect(api().options.map((option) => option.prompt)).toEqual(["Run smoke test first"]);
  });

  it("re-fetches when model or thinking settings change", async () => {
    const { mount, api, element } = setup();
    setThreadMessages("thread-scope-1", [
      { role: "assistant", text: "Tests passed. Continue?", runId: "run-1" },
    ]);

    await using screen = await mount({
      threadId: "thread-scope-1",
      model: { instanceId: "pi-1", model: "cpa/cpa-small" },
    });
    await act(async () => completeDraftCalls[0]!.resolve(["Continue"]));
    expect(api().options[0]?.prompt).toBe("Continue");

    // Switching model invalidates the previous cache scope.
    await screen.rerender(
      element({
        threadId: "thread-scope-1",
        model: { instanceId: "pi-1", model: "cpa/cpa-worker" },
      }),
    );
    expect(completeDraftCalls).toHaveLength(2);
    await act(async () => completeDraftCalls[1]!.resolve(["Ship it"]));
    expect(api().options[0]?.prompt).toBe("Ship it");

    // Switching thinking level also invalidates the cache scope.
    mockSettings = { promptSuggestionsEnabled: true, draftCompletionThinking: "low" };
    await screen.rerender(
      element({
        threadId: "thread-scope-1",
        model: { instanceId: "pi-1", model: "cpa/cpa-worker" },
      }),
    );
    expect(completeDraftCalls).toHaveLength(3);
    await act(async () => completeDraftCalls[2]!.resolve(["Ship with release notes"]));
    expect(api().options[0]?.prompt).toBe("Ship with release notes");
  });

  it("falls back to a native prompt suggestion when completeDraft returns empty", async () => {
    const { mount, api } = setup();
    setThreadMessages("thread-fallback-1", [
      { role: "assistant", text: "Build succeeded.", runId: "run-1" },
    ]);

    await using _screen = await mount({
      threadId: "thread-fallback-1",
      fallbackSuggestion: "Run the end-to-end suite",
    });
    expect(api().loading).toBe(true);
    expect(api().options).toEqual([]);

    await act(async () => completeDraftCalls[0]!.resolve([]));
    expect(api().loading).toBe(false);
    expect(api().options.map((option) => option.prompt)).toEqual(["Run the end-to-end suite"]);
  });

  it("suppresses requests while running, when a formal request is pending, or after dismiss", async () => {
    const { mount, api, element } = setup();
    setThreadMessages("thread-suppress-1", [
      { role: "assistant", text: "Proceed?", runId: "run-1" },
    ]);

    await using screen = await mount({
      threadId: "thread-suppress-1",
      isRunning: true,
    });
    expect(completeDraftCalls).toHaveLength(0);

    await screen.rerender(
      element({
        threadId: "thread-suppress-1",
        isRunning: false,
        hasPendingFormalRequest: true,
      }),
    );
    expect(completeDraftCalls).toHaveLength(0);

    await screen.rerender(
      element({
        threadId: "thread-suppress-1",
        isRunning: false,
        hasPendingFormalRequest: false,
      }),
    );
    expect(completeDraftCalls).toHaveLength(1);
    await act(async () => completeDraftCalls[0]!.resolve(["Yes, proceed"]));
    expect(api().options).toHaveLength(1);

    await act(async () => api().dismiss());
    expect(api().dismissed).toBe(true);
    expect(api().options).toEqual([]);
  });
});
