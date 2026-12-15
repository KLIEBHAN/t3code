import {
  getLocalThreadOpensVersion,
  subscribeLocalThreadOpens,
} from "@t3tools/client-runtime/state/thread-search";
import { useMessages } from "gt-react-native";
import { useSyncExternalStore } from "react";

import { buildThreadListRowItems } from "./threadList";
import { recentThreadListLayout } from "./threadListV2";
import { useThreadList } from "./useThreadList";

// Fork: keep the upstream hook mounted across search transitions so loaded settled
// pages survive. Pause paging only while the recent list actually replaces the shelves.
export function useThreadListV2(
  input: Parameters<typeof useThreadList>[0] & {
    readonly searchActive: boolean;
  },
) {
  const resolve = useMessages();
  const opensVersion = useSyncExternalStore(subscribeLocalThreadOpens, getLocalThreadOpensVersion);
  const layout = recentThreadListLayout(input, opensVersion);
  const list = useThreadList(layout === null ? input : { ...input, settledLimit: 0 });
  if (layout === null) return list;

  const items = buildThreadListRowItems({
    items: layout.items,
    pendingTasks: list.items.flatMap((row) =>
      row.type === "list-pending" ? [row.pendingTask] : [],
    ),
    snoozeLabelNow: `${input.now.slice(0, 16)}:00.000Z`,
    snoozeEnvironmentIds: input.snoozeEnvironmentIds,
    pinReorderEnvironmentIds: input.pinReorderEnvironmentIds,
    activeReorderEnvironmentIds: input.activeReorderEnvironmentIds,
    workingShelfEnabled: input.workingShelfEnabled || input.projectFolders != null,
    queuedThreadKeys: input.queuedThreadKeys,
    moveAvailability: new Map(
      list.items.flatMap((row) =>
        row.type === "list-thread"
          ? [[`${row.item.thread.environmentId}:${row.item.thread.id}`, row] as const]
          : [],
      ),
    ),
    resolve,
  });
  return { ...list, layout, items, contentOnlyThreadKeys: layout.contentOnlyThreadKeys };
}
