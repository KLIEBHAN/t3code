/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { InboxIcon } from "lucide-react";

import { setNeedsYouOpen, threadsNeedingYouAtom } from "../../state/needsYou";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { Badge } from "../ui/badge";

/** Fork: shows only while a thread waits on the user, so an empty list takes no room. */
export function NeedsYouButton() {
  const count = useAtomValue(threadsNeedingYouAtom, (threads) => threads.length);
  if (count === 0) return null;
  return (
    // The button clips its overflow, so the count sits beside it.
    <span className="relative flex">
      <SidebarHeaderIconButton
        label={count === 1 ? "1 thread needs you" : `${count} threads need you`}
        onClick={() => setNeedsYouOpen(true)}
      >
        <InboxIcon />
      </SidebarHeaderIconButton>
      <span aria-hidden className="pointer-events-none absolute -top-1 -right-1 flex">
        <Badge size="sm">{count > 9 ? "9+" : count}</Badge>
      </span>
    </span>
  );
}
