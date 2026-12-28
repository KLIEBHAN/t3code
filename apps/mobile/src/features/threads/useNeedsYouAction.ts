/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";

import { finishedUnreadThreadsAtom, threadsNeedingYouAtom } from "../../state/needs-you";

/**
 * Fork: the thread list's button for the inbox, always reachable. As on the
 * desktop, `waiting` leaves finished threads out.
 */
export function useNeedsYouAction() {
  const navigation = useNavigation();
  const waiting = useAtomValue(threadsNeedingYouAtom, (threads) => threads.length);
  const finished = useAtomValue(finishedUnreadThreadsAtom, (threads) => threads.length);

  return {
    accessibilityLabel:
      waiting === 0
        ? finished
          ? "Finished threads"
          : "Needs you"
        : waiting === 1
          ? "1 thread needs you"
          : `${waiting} threads need you`,
    waiting,
    onPress: () => navigation.navigate("NeedsYou"),
  };
}
