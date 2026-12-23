import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";

import { finishedUnreadThreadsAtom } from "../../state/finished-threads";

/** Fork: the thread list's button for the Finished sheet, only while a finished thread is unread. */
export function useFinishedThreadsAction() {
  const navigation = useNavigation();
  const hasFinishedThreads = useAtomValue(
    finishedUnreadThreadsAtom,
    (threads) => threads.length > 0,
  );
  return hasFinishedThreads
    ? {
        // oxlint-disable-next-line t3code/no-untranslated-copy -- fork text stays English
        accessibilityLabel: "Finished threads",
        onPress: () => navigation.navigate("FinishedThreads"),
      }
    : null;
}
