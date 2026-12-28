import { makeNeedsYouAtoms } from "@t3tools/client-runtime/state/needs-you";

import { environmentThreadShells } from "./threads";
import { queuedThreadKeysAtom } from "./use-thread-outbox";

export const {
  threadsNeedingYouAtom,
  finishedUnreadThreadsAtom,
  snoozedThreadsAtom,
  inboxWorkAtom,
} = makeNeedsYouAtoms(environmentThreadShells.navigationThreadShellsAtom, queuedThreadKeysAtom);
