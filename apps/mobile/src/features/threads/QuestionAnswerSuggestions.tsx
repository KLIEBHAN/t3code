// Fork: the composer's suggestion bar for an answer in the user's own words.
import type { CompletionQuestion } from "@t3tools/client-runtime/state/draft-completion";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { useServerConfigs } from "../../state/entities";
import { ComposerSuggestionBar } from "./ComposerSuggestionBar";
import { useComposerSuggestions } from "./useComposerSuggestions";

/** The answer field in use. */
export interface FocusedAnswer {
  readonly thread: EnvironmentThreadShell;
  /** Identifies the question among all that are open. */
  readonly draftKey: string;
  readonly question: CompletionQuestion & { readonly id: string };
  /** Replaces the field's text, which the native input owns. */
  readonly apply: (answer: string) => void;
}

export function QuestionAnswerSuggestions(props: {
  readonly focused: FocusedAnswer;
  readonly answer: string;
}) {
  const { thread, draftKey, question, apply } = props.focused;
  const { environmentId, id: threadId, latestRun, modelSelection } = thread;
  const serverConfig = useServerConfigs().get(environmentId) ?? null;
  const suggestions = useComposerSuggestions({
    environmentId,
    threadId,
    threadDetailRef: { environmentId, threadId },
    latestRun,
    draftKey,
    draft: props.answer,
    serverConfig,
    selectedProviderDriver:
      serverConfig?.providers.find(({ instanceId }) => instanceId === modelSelection.instanceId)
        ?.driver ?? null,
    selectedModelSelection: modelSelection,
    allowsSuggestions: true,
    offersAutomaticSuggestions: true,
    answering: question,
  });
  const accept = (answer: string | null) => {
    if (answer !== null) apply(answer);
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
