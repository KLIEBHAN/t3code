// Fork: the composer's suggestion bar for an answer in the user's own words.
import type { CompletionQuestion } from "@t3tools/client-runtime/state/draft-completion";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { useServerConfigs } from "../../state/entities";
import { ComposerSuggestionBar } from "./ComposerSuggestionBar";
import { useComposerSuggestions } from "./useComposerSuggestions";

export function QuestionAnswerSuggestions(props: {
  readonly thread: EnvironmentThreadShell;
  /** Identifies the question among all that are open. */
  readonly draftKey: string;
  readonly question: CompletionQuestion;
  readonly answer: string;
  readonly onAccept: (answer: string) => void;
}) {
  const { environmentId, id: threadId, latestRun, modelSelection } = props.thread;
  const serverConfig = useServerConfigs().get(environmentId) ?? null;
  const suggestions = useComposerSuggestions({
    environmentId,
    threadId,
    threadDetailRef: { environmentId, threadId },
    latestRun,
    draftKey: props.draftKey,
    draft: props.answer,
    serverConfig,
    selectedProviderDriver:
      serverConfig?.providers.find(({ instanceId }) => instanceId === modelSelection.instanceId)
        ?.driver ?? null,
    selectedModelSelection: modelSelection,
    allowsSuggestions: true,
    offersAutomaticSuggestions: true,
    answering: props.question,
  });
  const accept = (answer: string | null) => {
    if (answer !== null) props.onAccept(answer);
  };
  return (
    <ComposerSuggestionBar
      draft={props.answer}
      suggestion={suggestions.suggestion}
      hasNextWord={suggestions.nextWord !== null}
      pending={suggestions.pending}
      notice={suggestions.notice}
      alternativeIndex={suggestions.alternativeIndex}
      alternativeCount={suggestions.alternativeCount}
      onAcceptAll={() => accept(suggestions.acceptAll())}
      onAcceptNextWord={() => accept(suggestions.acceptNextWord())}
      onCycle={suggestions.cycle}
      onRefresh={suggestions.refresh}
      onDismiss={suggestions.dismiss}
    />
  );
}
