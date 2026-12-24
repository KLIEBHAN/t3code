// Fork: the model and the context of a draft completion request, for web and mobile.
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings } from "@t3tools/contracts/settings";

/** The Pi model a completion request names, with the provider instance it runs on. */
export interface DraftCompletionModel {
  readonly instanceId: string;
  readonly model: string;
}

/** The model set in Labs, else the thread's own when it is one of Pi's, else the server's choice. */
export const resolveDraftCompletionModel = (
  settings:
    | Pick<ServerSettings, "draftCompletionModel" | "draftCompletionInstanceId">
    | null
    | undefined,
  thread: { readonly driver: string | null | undefined } & Pick<
    ModelSelection,
    "instanceId" | "model"
  >,
): DraftCompletionModel | undefined => {
  const model = settings?.draftCompletionModel?.trim() ?? "";
  const instanceId = settings?.draftCompletionInstanceId?.trim() ?? "";
  if (model !== "" && instanceId !== "") return { instanceId, model };
  return thread.driver === "pi" && thread.model.includes("/")
    ? { instanceId: thread.instanceId, model: thread.model }
    : undefined;
};

/** Identifies a model in answers, so a change of model drops the old one's answer. */
export const draftCompletionModelKey = (model: DraftCompletionModel | undefined) =>
  model === undefined ? "" : `${model.instanceId}\u0000${model.model}`;

/** The request fields for `model`; none leave the choice to the server. */
export const draftCompletionModelFields = (model: DraftCompletionModel | undefined) =>
  model === undefined ? {} : { instanceId: model.instanceId, model: model.model };

export interface ThreadCompletionMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly runId: string | null;
  readonly streaming: boolean;
}

export interface DraftCompletionContext {
  readonly lastUser?: string;
  readonly lastAssistant?: string;
  /** Earlier messages, oldest first; needs pi-prompt-autocomplete 0.9.0, older ones ignore it. */
  readonly recent?: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>;
}

// The extension keeps this much of the latest assistant and user message (its
// MAX_LATEST_ASSISTANT_MESSAGE_CHARS and MAX_LATEST_USER_MESSAGE_CHARS); sending more
// only costs transfer.
const CONTEXT_ASSISTANT_CHARS = 3_000;
const CONTEXT_USER_CHARS = 1_200;
// The extension keeps the newest 6 earlier messages, each from its first 600 characters.
const EARLIER_MESSAGES = 6;
const EARLIER_MESSAGE_CHARS = 1_200;

/** The start and end of `text` within `maxChars`, like the extension's own cut. */
const keepStartAndEnd = (text: string, maxChars: number) => {
  if (text.length <= maxChars) return text;
  const separator = "\n…\n";
  const head = Math.ceil((maxChars - separator.length) / 2);
  const tail = Math.floor((maxChars - separator.length) / 2);
  return `${text.slice(0, head)}${separator}${text.slice(-tail)}`;
};

/** The user and assistant messages among a thread's turn items, oldest first. */
export const turnItemMessages = (
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ReadonlyArray<ThreadCompletionMessage> =>
  items.flatMap(({ item }): ReadonlyArray<ThreadCompletionMessage> =>
    item.type === "user_message"
      ? [{ role: "user", text: item.text, runId: item.runId, streaming: false }]
      : item.type === "assistant_message"
        ? [{ role: "assistant", text: item.text, runId: item.runId, streaming: item.streaming }]
        : [],
  );

/** The user messages and each run's final answer, without the narration before it. */
const withoutNarration = (messages: ReadonlyArray<ThreadCompletionMessage>) => {
  const finalAnswer = new Map<string, ThreadCompletionMessage>();
  for (const message of messages) {
    if (message.role === "assistant" && message.runId !== null) {
      finalAnswer.set(message.runId, message);
    }
  }
  return messages.filter(
    (message) =>
      !message.streaming &&
      message.text.trim() !== "" &&
      (message.role === "user" ||
        message.runId === null ||
        finalAnswer.get(message.runId) === message),
  );
};

/**
 * The latest finished answer, its run's user message, and the earlier messages, oldest first.
 * A run a subagent or schedule started has no user message; an older one goes only among the earlier ones,
 * which hold user messages and each run's final answer, not the narration before it.
 */
export const latestExchange = (messages: ReadonlyArray<ThreadCompletionMessage>) => {
  const assistantIndex = messages.findLastIndex(
    (message) => message.role === "assistant" && !message.streaming,
  );
  const assistant = messages[assistantIndex];
  const user =
    assistant?.runId == null
      ? undefined
      : messages.findLast(
          (message) => message.role === "user" && message.runId === assistant.runId,
        );
  const earlier = withoutNarration(messages.slice(0, assistantIndex + 1)).filter(
    (message) => message !== user && message !== assistant,
  );
  return {
    lastUser: user?.text,
    lastAssistant: assistant?.text,
    earlier: earlier.slice(-EARLIER_MESSAGES),
  };
};

/** Context for a request from `latestExchange`, cut as the extension uses it. */
export const draftCompletionContext = ({
  lastUser,
  lastAssistant,
  earlier,
}: ReturnType<typeof latestExchange>): DraftCompletionContext => {
  const recent = earlier.flatMap(({ role, text }) => {
    const kept = text.trim().slice(0, EARLIER_MESSAGE_CHARS);
    return kept === "" ? [] : [{ role, text: kept }];
  });
  return {
    ...(lastUser === undefined
      ? {}
      : { lastUser: keepStartAndEnd(lastUser.trim(), CONTEXT_USER_CHARS) }),
    ...(lastAssistant === undefined
      ? {}
      : { lastAssistant: keepStartAndEnd(lastAssistant.trim(), CONTEXT_ASSISTANT_CHARS) }),
    ...(recent.length === 0 ? {} : { recent }),
  };
};

/** What an answer to a question needs of it. */
export type CompletionQuestion = Pick<OrchestrationV2UserInputQuestion, "question" | "options">;

/**
 * Context for an answer to `question`, which stands where the model looks first, in the place of
 * the latest answer. A request its turn has not answered yet stays the latest user message; one it
 * has answered goes before that answer, among the earlier messages.
 */
export const questionCompletionContext = (
  messages: ReadonlyArray<ThreadCompletionMessage>,
  question: CompletionQuestion,
): DraftCompletionContext => {
  const kept = withoutNarration(messages);
  const newest = kept.at(-1);
  const unanswered = newest?.role === "user" ? newest : undefined;
  const options = question.options.map(({ label, description }) =>
    description === label ? `- ${label}` : `- ${label}: ${description}`,
  );
  return draftCompletionContext({
    lastUser: unanswered?.text,
    lastAssistant: [question.question, ...(options.length === 0 ? [] : ["", ...options])].join(
      "\n",
    ),
    earlier: kept.filter((message) => message !== unanswered).slice(-EARLIER_MESSAGES),
  });
};
