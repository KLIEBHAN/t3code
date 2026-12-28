// Fork: the sync type checks this package by itself, and upstream's shared/wrappedReport.ts uses
// Map.groupBy, which the `lib` in upstream's apps/web/tsconfig.json lacks. Types only; drop this
// once that `lib` includes ES2024 collections.
/// <reference lib="es2024.collection" />

import { makeNeedsYouAtoms } from "@t3tools/client-runtime/state/needs-you";
import { create } from "zustand";

import { environmentThreadShells } from "./threads";

export const {
  threadsNeedingYouAtom,
  finishedUnreadThreadsAtom,
  snoozedThreadsAtom,
  inboxWorkAtom,
} = makeNeedsYouAtoms(environmentThreadShells.navigationThreadShellsAtom);

export const useNeedsYouOpen = create<{ readonly open: boolean }>(() => ({ open: false }));

export function setNeedsYouOpen(open: boolean) {
  useNeedsYouOpen.setState({ open });
}
