import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { AppearancePreferencesProvider } from "../src/features/settings/appearance/AppearancePreferencesProvider";

export function nativeRoot(registry = AtomRegistry.make()) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = globals.IS_REACT_ACT_ENVIRONMENT;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  return {
    container,
    render(children: ReactNode) {
      root.render(
        <RegistryContext value={registry}>
          <AppearancePreferencesProvider>{children}</AppearancePreferencesProvider>
        </RegistryContext>,
      );
    },
    [Symbol.dispose]() {
      try {
        act(() => root.unmount());
      } finally {
        if (previous === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT;
        else globals.IS_REACT_ACT_ENVIRONMENT = previous;
        registry.dispose();
      }
    },
  };
}
