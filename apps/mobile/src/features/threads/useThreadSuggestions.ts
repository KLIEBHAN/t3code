import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { useServerConfigs } from "../../state/entities";
import { useComposerSuggestions, type UseComposerSuggestionsInput } from "./useComposerSuggestions";

/** Fork: the composer's suggestions for a thread outside its composer, with the thread's model. */
export function useThreadSuggestions(
  thread: EnvironmentThreadShell,
  input: Pick<UseComposerSuggestionsInput, "draftKey" | "draft" | "answering"> & {
    readonly enabled?: boolean;
  },
) {
  const { environmentId, id: threadId, latestRun, modelSelection } = thread;
  const { enabled = true, ...draft } = input;
  const serverConfig = useServerConfigs().get(environmentId) ?? null;
  return useComposerSuggestions({
    ...draft,
    environmentId,
    threadId,
    threadDetailRef: { environmentId, threadId },
    latestRun,
    serverConfig,
    selectedProviderDriver:
      serverConfig?.providers.find(({ instanceId }) => instanceId === modelSelection.instanceId)
        ?.driver ?? null,
    selectedModelSelection: modelSelection,
    allowsSuggestions: enabled,
    offersAutomaticSuggestions: enabled,
  });
}
