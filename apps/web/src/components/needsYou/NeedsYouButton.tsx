/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { InboxIcon } from "lucide-react";

import {
  finishedUnreadThreadsAtom,
  setNeedsYouOpen,
  threadsNeedingYouAtom,
} from "../../state/needsYou";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { Badge } from "../ui/badge";

/** Fork: shows only while the list has something, and counts only what waits on the user. */
export function NeedsYouButton() {
  const count = useAtomValue(threadsNeedingYouAtom, (threads) => threads.length);
  const finished = useAtomValue(finishedUnreadThreadsAtom, (threads) => threads.length);
  if (count + finished === 0) return null;
  return (
    // The button clips its overflow, so the count sits beside it.
    <span className="relative flex motion-safe:animate-step-in">
      <SidebarHeaderIconButton
        label={
          count === 0
            ? "Finished threads"
            : count === 1
              ? "1 thread needs you"
              : `${count} threads need you`
        }
        onClick={() => setNeedsYouOpen(true)}
      >
        <InboxIcon />
      </SidebarHeaderIconButton>
      {count === 0 ? null : (
        <span
          aria-hidden
          className="pointer-events-none absolute -top-1 -right-1 flex motion-safe:animate-step-in"
        >
          <Badge size="sm">{count > 9 ? "9+" : count}</Badge>
        </span>
      )}
    </span>
  );
}
