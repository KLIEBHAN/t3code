import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import { finishedUnreadThreads, threadsNeedingYou } from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as Atom from "effect/reactivity/Atom";
import { create } from "zustand";

import { environmentThreadShells } from "./threads";

export const threadsNeedingYouAtom = Atom.make((get) =>
  threadsNeedingYou(get(environmentThreadShells.navigationThreadShellsAtom)),
).pipe(
  Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
  Atom.withLabel("web-threads-needing-you"),
);

export const finishedUnreadThreadsAtom = Atom.make((get) =>
  finishedUnreadThreads(
    get(environmentThreadShells.navigationThreadShellsAtom),
    new Date().toISOString(),
  ),
).pipe(
  Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
  Atom.withLabel("web-finished-unread-threads"),
);

export const useNeedsYouOpen = create<{ readonly open: boolean }>(() => ({ open: false }));

export function setNeedsYouOpen(open: boolean) {
  useNeedsYouOpen.setState({ open });
}
