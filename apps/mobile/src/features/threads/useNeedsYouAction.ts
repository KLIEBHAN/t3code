/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";

import { finishedUnreadThreadsAtom, threadsNeedingYouAtom } from "../../state/needs-you";

/**
 * Fork: the thread list's button for the inbox, only while the inbox has something. As on the
 * desktop, `waiting` leaves finished threads out.
 */
export function useNeedsYouAction() {
  const navigation = useNavigation();
  const waiting = useAtomValue(threadsNeedingYouAtom, (threads) => threads.length);
  const finished = useAtomValue(finishedUnreadThreadsAtom, (threads) => threads.length);
  if (waiting + finished === 0) return null;
  return {
    accessibilityLabel:
      waiting === 0
        ? "Finished threads"
        : waiting === 1
          ? "1 thread needs you"
          : `${waiting} threads need you`,
    waiting,
    onPress: () => navigation.navigate("NeedsYou"),
  };
}
