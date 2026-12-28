import { useAtomValue } from "@effect/atom-react";
import { InboxIcon } from "lucide-react";

import { isMacPlatform } from "../../lib/utils";
import {
  finishedUnreadThreadsAtom,
  setNeedsYouOpen,
  threadsNeedingYouAtom,
} from "../../state/needsYou";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { Badge } from "../ui/badge";

/** Fork: counts only what waits on the user. */
export function NeedsYouButton() {
  const count = useAtomValue(threadsNeedingYouAtom, (threads) => threads.length);
  const finished = useAtomValue(finishedUnreadThreadsAtom, (threads) => threads.length);
  const shortcut = isMacPlatform(navigator.platform) ? "⌘⇧Y" : "Ctrl+Shift+Y";
  const baseLabel =
    count === 0
      ? finished
        ? "Finished threads"
        : "Needs you"
      : count === 1
        ? "1 thread needs you"
        : `${count} threads need you`;

  return (
    // The button clips its overflow, so the count sits beside it.
    <span className="relative flex motion-safe:animate-step-in">
      <SidebarHeaderIconButton
        label={`${baseLabel} (${shortcut})`}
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
