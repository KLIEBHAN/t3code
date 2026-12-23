import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import { threadsNeedingYou } from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { Atom } from "effect/reactivity";
import { create } from "zustand";

import { environmentThreadShells } from "./threads";

export const threadsNeedingYouAtom = Atom.make((get) =>
  threadsNeedingYou(get(environmentThreadShells.navigationThreadShellsAtom)),
).pipe(
  Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
  Atom.withLabel("web-threads-needing-you"),
);

export const useNeedsYouOpen = create<{ readonly open: boolean }>(() => ({ open: false }));

export function setNeedsYouOpen(open: boolean) {
  useNeedsYouOpen.setState({ open });
}
