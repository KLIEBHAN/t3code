// Fork: React and helper tests for mobile Labs prompt-suggestion, completion model, and thinking controls.
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { AuthSettingsWriteScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { nativeRoot } from "../../../test/renderNative.fork";
import { environmentCatalog } from "../../connection/catalog";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import {
  CHAT_MODEL_CHOICE_ID,
  PromptSuggestionsBetaSection,
  resolveDraftCompletionModelChoices,
} from "./PromptSuggestionsBetaSection";

const ENV_MAC_MINI = EnvironmentId.make("env-mac-mini");
const ENV_MACBOOK = EnvironmentId.make("env-macbook");

function makeServerConfig(
  overrides: {
    readonly settings?: Partial<ServerConfig["settings"]>;
    readonly providers?: ServerConfig["providers"];
    readonly managedPolicy?: ServerConfig["managedPolicy"];
  } = {},
): ServerConfig {
  return {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      ...overrides.settings,
    },
    providers: overrides.providers ?? [
      {
        instanceId: ProviderInstanceId.make("pi"),
        driver: "pi",
        displayName: "Pi",
        enabled: true,
        models: [
          { slug: "cpa/cpa-worker-plus" },
          { slug: "cpa/cpa-small" },
          { slug: "cpa/hidden-model" },
          { slug: "no-slash-ignored" },
        ],
      } as unknown as ServerConfig["providers"][number],
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        models: [{ slug: "openai/gpt-5.4" }],
      } as unknown as ServerConfig["providers"][number],
    ],
    managedPolicy: overrides.managedPolicy,
  } as unknown as ServerConfig;
}

describe("resolveDraftCompletionModelChoices", () => {
  it("filters hidden and non-Pi models, respects modelOrder, and keeps saved delisted models", () => {
    const config = makeServerConfig({
      settings: {
        draftCompletionModel: "cpa/old-model",
        draftCompletionInstanceId: "pi",
        providerModelPreferences: {
          pi: {
            hiddenModels: ["cpa/hidden-model"],
            modelOrder: ["cpa/cpa-small", "cpa/cpa-worker-plus"],
          },
        } as ServerConfig["settings"]["providerModelPreferences"],
      },
    });

    const result = resolveDraftCompletionModelChoices(config);
    expect(result.selectedLabel).toBe("cpa/old-model");
    expect(result.choices.map((choice) => choice.label)).toEqual([
      "cpa/old-model",
      "cpa/cpa-small",
      "cpa/cpa-worker-plus",
    ]);
  });

  it("defaults to Like the chat when no completion model is saved and suffixes multiple Pi providers", () => {
    const config = makeServerConfig({
      providers: [
        {
          instanceId: ProviderInstanceId.make("pi-a"),
          driver: "pi",
          displayName: "Pi A",
          enabled: true,
          models: [{ slug: "cpa/cpa-small" }],
        } as unknown as ServerConfig["providers"][number],
        {
          instanceId: ProviderInstanceId.make("pi-b"),
          driver: "pi",
          displayName: "Pi B",
          enabled: true,
          models: [{ slug: "cpa/cpa-small" }],
        } as unknown as ServerConfig["providers"][number],
      ],
    });

    const result = resolveDraftCompletionModelChoices(config);
    expect(result.selectedId).toBe(CHAT_MODEL_CHOICE_ID);
    expect(result.selectedLabel).toBe("Like the chat");
    expect(result.choices.map((choice) => choice.label)).toEqual([
      "cpa/cpa-small (Pi A)",
      "cpa/cpa-small (Pi B)",
    ]);
  });
});

function connectedMachines(
  machines: ReadonlyArray<{
    environmentId: EnvironmentId;
    label: string;
    writable: boolean;
    config: ServerConfig;
  }>,
) {
  const entries = new Map(
    machines.map(({ environmentId, label }) => [
      environmentId,
      {
        target: new PrimaryConnectionTarget({
          environmentId,
          label,
          httpBaseUrl: `https://${environmentId}.example.test`,
          wsBaseUrl: `wss://${environmentId}.example.test`,
        }),
        enabled: true,
        profile: Option.none(),
      },
    ]),
  );
  const seed = { skipInitialRun: true };
  return AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({ isReady: true, entries }),
        seed,
      ),
      ...machines.flatMap(({ environmentId, writable, config }) => [
        Atom.initialValue(
          environmentCatalog.stateAtom(environmentId),
          AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, phase: "connected" as const }),
          seed,
        ),
        Atom.initialValue(
          environmentSession.initialConfigAtom(environmentId),
          AsyncResult.success(Option.some(config)),
          seed,
        ),
        Atom.initialValue(
          environmentSession.sessionStateAtom(environmentId),
          AsyncResult.success<AuthSessionState>({
            authenticated: true,
            auth: {
              policy: "remote-reachable",
              bootstrapMethods: [],
              sessionMethods: [],
              sessionCookieName: "t3_session",
            },
            permissions: writable ? [AuthSettingsWriteScope] : [],
          }),
          seed,
        ),
      ]),
    ],
  });
}

describe("PromptSuggestionsBetaSection", () => {
  it("hides model and thinking rows while suggestions are off, and patches settings from both sheets when enabled", async () => {
    const config = makeServerConfig({
      settings: {
        promptSuggestionsEnabled: false,
        draftCompletionModel: "cpa/cpa-small",
        draftCompletionInstanceId: "pi",
        draftCompletionThinking: "low",
      },
    });
    const registry = connectedMachines([
      { environmentId: ENV_MAC_MINI, label: "Mac mini", writable: true, config },
    ]);
    using root = nativeRoot(registry);
    using update = vi
      .spyOn(serverEnvironment.updateSettings, "run")
      .mockImplementation((registry, { environmentId, input }) =>
        Effect.sync(() => {
          const node = registry.ensureNode(serverEnvironment.configValueAtom(environmentId));
          const current = node.value()!;
          const settings = applyServerSettingsPatch(current.settings, input.patch);
          node.setInitialValue({ ...current, settings });
          return settings;
        }),
      );
    const { container } = root;
    const row = (prefix: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label^="${prefix}"]`);
    const pick = (label: string) =>
      act(async () => {
        container
          .querySelector<HTMLButtonElement>(`button[role="radio"][aria-label="${label}"]`)!
          .click();
      });
    await act(async () => root.render(<PromptSuggestionsBetaSection />));
    expect(row("Completion model")).toBeNull();
    expect(row("Completion thinking")).toBeNull();

    await act(async () => container.querySelector<HTMLInputElement>('[role="switch"]')!.click());
    expect(row("Completion model")?.textContent).toContain("cpa/cpa-small");
    expect(row("Completion thinking")?.textContent).toContain("Low");

    await act(async () => row("Completion model")!.click());
    expect(container.querySelector('[role="dialog"] h2')?.textContent).toBe("Completion model");
    await pick("cpa/cpa-worker-plus");
    expect(update).toHaveBeenLastCalledWith(registry, {
      environmentId: ENV_MAC_MINI,
      input: {
        patch: { draftCompletionModel: "cpa/cpa-worker-plus", draftCompletionInstanceId: "pi" },
      },
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(row("Completion model")?.textContent).toContain("cpa/cpa-worker-plus");

    await act(async () => row("Completion model")!.click());
    await pick("Like the chat");
    expect(update).toHaveBeenLastCalledWith(registry, {
      environmentId: ENV_MAC_MINI,
      input: { patch: { draftCompletionModel: "", draftCompletionInstanceId: "" } },
    });
    expect(row("Completion model")?.textContent).toContain("Like the chat");

    await act(async () => row("Completion thinking")!.click());
    await pick("High");
    expect(update).toHaveBeenLastCalledWith(registry, {
      environmentId: ENV_MAC_MINI,
      input: { patch: { draftCompletionThinking: "high" } },
    });
    expect(row("Completion thinking")?.textContent).toContain("High");
  });

  it("disables rows when lacking write scope and scopes sections per environment when multiple machines connect", async () => {
    using root = nativeRoot(
      connectedMachines([
        {
          environmentId: ENV_MAC_MINI,
          label: "Mac mini",
          writable: false,
          config: makeServerConfig({ settings: { promptSuggestionsEnabled: true } }),
        },
        {
          environmentId: ENV_MACBOOK,
          label: "MacBook",
          writable: true,
          config: makeServerConfig({ settings: { promptSuggestionsEnabled: false } }),
        },
      ]),
    );
    const { container } = root;
    await act(async () => root.render(<PromptSuggestionsBetaSection />));
    expect(container.textContent).toContain("Beta: Suggest next prompt · Mac mini");
    expect(container.textContent).toContain("Beta: Suggest next prompt · MacBook");
    const switches = container.querySelectorAll<HTMLInputElement>('[role="switch"]');
    expect([...switches].map((control) => control.disabled)).toEqual([true, false]);
    for (const label of ["Completion model", "Completion thinking"]) {
      const row = container.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`);
      expect(row?.disabled).toBe(true);
    }
  });
});
