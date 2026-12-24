import { resolveDraftCompletionModel } from "@t3tools/client-runtime/state/draft-completion";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";

/** The model that completes text for a thread outside its composer. */
export function useThreadCompletionModel(threadRef: ScopedThreadRef) {
  const settings = useServerConfigs().get(threadRef.environmentId)?.settings;
  const providers = useEnvironmentProviders().get(threadRef.environmentId);
  const selection = useQuietThreadShell(threadRef)?.modelSelection;
  return selection === undefined
    ? undefined
    : resolveDraftCompletionModel(settings, {
        ...selection,
        driver: providers?.find(({ instanceId }) => instanceId === selection.instanceId)?.driver,
      });
}
