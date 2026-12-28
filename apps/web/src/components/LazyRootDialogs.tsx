import { useAtomValue } from "@effect/atom-react";
import { lazy, Suspense, useEffect } from "react";

import { isMacPlatform } from "../lib/utils";
import { finishCustomSnooze, useCustomSnoozeRequest } from "./customSnoozeDialogStore";
import { DialogWindow } from "./DialogWindow";
import { mcpAppDialogRequestAtom } from "./mcp/useInAnotherAppDialogStore";
import { setNeedsYouOpen, useNeedsYouOpen } from "../state/needsYou";

const LazyCustomSnoozeDialog = lazy(() =>
  import("./CustomSnoozeDialog").then((module) => ({ default: module.CustomSnoozeDialog })),
);
const LazyUseInAnotherAppDialog = lazy(() =>
  import("./mcp/UseInAnotherAppDialog").then((module) => ({
    default: module.UseInAnotherAppDialog,
  })),
);

export function CustomSnoozeDialogHost() {
  const request = useCustomSnoozeRequest((state) => state.request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves any pending snooze request promise with null when the dialog host unmounts
  useEffect(() => () => finishCustomSnooze(null), []);
  if (!request) return null;
  return (
    <DialogWindow onWindowClosed={() => finishCustomSnooze(null)}>
      <Suspense fallback={null}>
        <LazyCustomSnoozeDialog />
      </Suspense>
    </DialogWindow>
  );
}

/** Hosted once at the root, so Cmd-K and Settings can open it from anywhere. */
export function UseInAnotherAppDialogHost() {
  const request = useAtomValue(mcpAppDialogRequestAtom);
  if (request === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyUseInAnotherAppDialog requested={request.environmentId} />
    </Suspense>
  );
}

const LazyNeedsYouDialog = lazy(() =>
  import("./needsYou/NeedsYouDialog").then((module) => ({ default: module.NeedsYouDialog })),
);

/** Fork: opened from the sidebar, Cmd-K, or Cmd/Ctrl+Shift+Y. */
export function NeedsYouDialogHost() {
  const open = useNeedsYouOpen((state) => state.open);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- global keyboard shortcut for toggling the fork Needs you dialog
  useEffect(() => {
    const isMac = isMacPlatform(navigator.platform);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || !event.shiftKey) return;
      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!mod || event.key.toLowerCase() !== "y") return;
      if (
        event.target instanceof Element &&
        event.target.closest("[data-terminal-owner], .t3-ghostty-input, .xterm") !== null
      ) {
        return;
      }
      event.preventDefault();
      setNeedsYouOpen(!useNeedsYouOpen.getState().open);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LazyNeedsYouDialog />
    </Suspense>
  );
}
