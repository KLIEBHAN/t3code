import { finishedUnreadThreads } from "@t3tools/client-runtime/state/needs-you";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { Atom } from "effect/reactivity";

import { scopedThreadKey } from "../lib/scopedEntities";
import { environmentThreadShells } from "./threads";
import { queuedThreadKeysAtom } from "./use-thread-outbox";

/** Fork: unread finished threads, without those whose next message waits to be sent. */
export const finishedUnreadThreadsAtom = Atom.make((get) => {
  const queued = get(queuedThreadKeysAtom);
  return finishedUnreadThreads(
    get(environmentThreadShells.navigationThreadShellsAtom),
    new Date().toISOString(),
  ).filter((thread) => !queued.has(scopedThreadKey(thread.environmentId, thread.id)));
}).pipe(
  Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
  Atom.withLabel("mobile:finished-unread-threads"),
);
