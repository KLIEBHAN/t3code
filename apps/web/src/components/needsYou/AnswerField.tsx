/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import {
  type CompletionQuestion,
  draftCompletionContext,
  latestExchange,
  questionCompletionContext,
} from "@t3tools/client-runtime/state/draft-completion";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type KeyboardEvent, type Ref, useState } from "react";

import { useServerConfigs } from "../../state/entities";
import { composerGhostRemainder, nextComposerGhostWord } from "../composerGhostText";
import { readThreadMessages, useDraftCompletion } from "../chat/useDraftCompletion";
import { useSuggestionAlternatives } from "../chat/useSuggestionAlternatives";
import { Kbd } from "../ui/kbd";
import { Textarea } from "../ui/textarea";
import { useThreadCompletionModel } from "./useThreadCompletionModel";

/**
 * The field for an answer or a reply in the user's own words, with the composer's suggestions and keys. Only
 * the focused field asks for one, so a list of open questions costs no model requests.
 */
export function AnswerField({
  threadRef,
  question,
  targetKey,
  value,
  disabled,
  onChange,
  inputRef,
}: {
  threadRef: ScopedThreadRef;
  /**
   * What `value` answers; absent when it replies to the thread. With an `initialAnswer` the field
   * edits that text as it is, so it gets no suggestions.
   */
  question?: CompletionQuestion & { readonly initialAnswer?: string | undefined };
  /** Identifies the field among all that are open. */
  targetKey: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const [focused, setFocused] = useState(false);
  const [caretAtEnd, setCaretAtEnd] = useState(true);
  const config = useServerConfigs().get(threadRef.environmentId);
  const model = useThreadCompletionModel(threadRef);
  const hasOptions = question !== undefined && question.options.length > 0;
  const [label, placeholder] =
    question === undefined
      ? ["Reply", "Write a reply"]
      : hasOptions
        ? ["Your own answer", "Or write your own answer"]
        : ["Answer", "Write an answer"];
  const request = {
    environmentId: threadRef.environmentId,
    targetKey,
    draft: value,
    enabled:
      focused &&
      !disabled &&
      question?.initialAnswer === undefined &&
      config?.settings.promptSuggestionsEnabled === true,
    model,
    readContext: () => {
      const messages = readThreadMessages(threadRef);
      return question === undefined
        ? draftCompletionContext(latestExchange(messages))
        : questionCompletionContext(messages, question);
    },
  };
  const completion = useDraftCompletion({
    ...request,
    whenEmpty: question !== undefined && !hasOptions,
  });
  const alternatives = useSuggestionAlternatives(request);
  const suggestion = alternatives.refreshing
    ? null
    : (alternatives.suggestion ?? completion.suggestion);
  const remainder = value.length === 0 ? suggestion : composerGhostRemainder(value, suggestion);
  const ghost = focused && caretAtEnd ? remainder : null;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.metaKey || !request.enabled) return;
    const { key, code, ctrlKey, altKey, shiftKey } = event;
    if (ctrlKey && !altKey && shiftKey && code === "Period") {
      alternatives.refresh(suggestion);
    } else if (ctrlKey && !altKey && !shiftKey && (key === "." || key === ",")) {
      alternatives.cycle(key === "." ? 1 : -1, suggestion);
    } else if (ghost !== null && !ctrlKey && !shiftKey && key === "Tab" && !altKey) {
      onChange(value + ghost);
    } else if (ghost !== null && !ctrlKey && !shiftKey && key === "ArrowRight" && altKey) {
      onChange(value + nextComposerGhostWord(ghost));
    } else if ((ghost !== null || alternatives.pending) && key === "Escape") {
      // Without this, the same press would close the dialog around the field.
      event.stopPropagation();
      alternatives.clear();
      completion.dismiss();
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    // Both layers share one grid cell, so the field grows with a suggestion that wraps.
    <div className="grid *:[grid-area:1/1]">
      <Textarea
        ref={inputRef}
        aria-label={label}
        placeholder={
          ghost !== null
            ? undefined
            : alternatives.pending && value.length === 0
              ? "Loading suggestions…"
              : placeholder
        }
        rows={1}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onSelect={({ currentTarget }) =>
          setCaretAtEnd(currentTarget.selectionStart === currentTarget.value.length)
        }
        onKeyDown={onKeyDown}
      />
      {ghost === null ? null : (
        <div
          aria-hidden
          data-answer-ghost
          dir="auto"
          className="pointer-events-none max-h-64 overflow-hidden px-3 py-1.5 text-base whitespace-pre-wrap wrap-anywhere sm:text-sm"
        >
          <span className="invisible">{value}</span>
          <span className="text-placeholder">{ghost}</span>
          <span className="ms-2 inline-flex align-middle">
            <Kbd dir="ltr" variant="outline">
              ⇥ Tab
            </Kbd>
          </span>
        </div>
      )}
    </div>
  );
}
