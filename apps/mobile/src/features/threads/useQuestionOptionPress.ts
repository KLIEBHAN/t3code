// Fork: share the double-tap gesture between the inbox and the thread's question card.
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { useRef } from "react";

export const SECOND_TAP_MS = 400;

export function useQuestionOptionPress(
  requestId: RuntimeRequestId,
  onSelect: (requestId: RuntimeRequestId, question: ThreadUserInputQuestion, value: string) => void,
  onSubmit: (() => void) | null,
) {
  const lastTap = useRef<{
    requestId: RuntimeRequestId;
    questionId: string;
    value: string;
    timestamp: number;
  } | null>(null);

  return (
    question: ThreadUserInputQuestion,
    value: string,
    selected: boolean,
    timestamp: number,
  ) => {
    const previous = lastTap.current;
    lastTap.current = null;
    if (!question.multiSelect) {
      // Selecting can fail while attachments are being prepared. Only send a confirmed selection.
      if (
        selected &&
        previous?.requestId === requestId &&
        previous.questionId === question.id &&
        previous.value === value &&
        timestamp > previous.timestamp &&
        timestamp - previous.timestamp <= SECOND_TAP_MS
      ) {
        onSubmit?.();
        return;
      }
      lastTap.current = { requestId, questionId: question.id, value, timestamp };
    }
    onSelect(requestId, question, value);
  };
}
