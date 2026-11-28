// Fork: pure prompt-suggestion and draft-completion logic for the mobile composer.
import { announcedRun } from "@t3tools/client-runtime/state/thread-activity-announcement";
import type {
  ModelSelection,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  RunId,
  ServerSettings,
} from "@t3tools/contracts";

/** The Pi model a completion request names, with the provider instance it runs on. */
export interface DraftCompletionModel {
  readonly instanceId: string;
  readonly model: string;
}

export interface DraftCompletionContext {
  readonly lastUser?: string;
  readonly lastAssistant?: string;
  /** Earlier messages, oldest first; needs pi-prompt-autocomplete 0.9.0, older ones ignore it. */
  readonly recent?: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>;
}

export interface ThreadCompletionMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly runId: string | null;
  readonly streaming: boolean;
}

export interface SuggestionPreview {
  /** Trailing fragment of the draft's unfinished word, shown muted before `remainder`. */
  readonly prefix: string;
  /** New text the suggestion adds beyond the draft. */
  readonly remainder: string;
}

export interface QuickReplyOption {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly recommended: boolean;
}

// Match the pi-prompt-autocomplete extension limits so transfer stays bounded.
const CONTEXT_ASSISTANT_CHARS = 3_000;
const CONTEXT_USER_CHARS = 1_200;
const EARLIER_MESSAGES = 6;
const EARLIER_MESSAGE_CHARS = 1_200;
const MAX_HEADLINE_CHARS = 140;
const MAX_QUICK_REPLY_OPTIONS = 3;
const TRAILING_LINES_TO_SCAN = 10;
const LIST_ITEM_PATTERN = /^\s*(?:[-*•]|\d+[.)]|[a-zA-Z][.)])\s+/;

/** The part of `suggestion` still to type beyond `draft`, or null when it does not continue `draft`. */
export function composerSuggestionRemainder(
  draft: string,
  suggestion: string | null,
): string | null {
  if (suggestion === null || suggestion.length <= draft.length) return null;
  if (draft.length === 0) return suggestion;
  return suggestion.startsWith(draft) ? suggestion.slice(draft.length) : null;
}

/** The next word of `remainder` with any leading whitespace, for word-by-word acceptance. */
export function nextComposerSuggestionWord(remainder: string): string {
  return /^\s*\S+/.exec(remainder)?.[0] ?? remainder;
}

/**
 * Formats `suggestion` for display in the suggestion bar. Mid-word completions keep the
 * draft's unfinished word prefix muted so the preview never starts with a severed fragment.
 */
export function formatSuggestionPreview(
  draft: string,
  suggestion: string | null,
): SuggestionPreview | null {
  const rawRemainder = composerSuggestionRemainder(draft, suggestion);
  if (rawRemainder === null) return null;
  if (draft.length === 0) {
    const trimmed = rawRemainder.trim();
    return trimmed.length > 0 ? { prefix: "", remainder: trimmed } : null;
  }
  const startsFreshWord = /\s$/.test(draft) || /^\s/.test(rawRemainder);
  if (startsFreshWord) {
    const trimmed = rawRemainder.trimStart();
    return trimmed.length > 0 ? { prefix: "", remainder: trimmed } : null;
  }
  const prefix = /\S+$/.exec(draft)?.[0] ?? "";
  return { prefix, remainder: rawRemainder };
}

/** Identifies a model in cached answers, so changing the model drops stale completions. */
export function draftCompletionModelKey(model: DraftCompletionModel | undefined): string {
  return model === undefined ? "" : `${model.instanceId}\u0000${model.model}`;
}

/** The request fields for `model`; omitted fields leave the choice to the server. */
export function draftCompletionModelFields(
  model: DraftCompletionModel | undefined,
): { readonly instanceId: string; readonly model: string } | Record<string, never> {
  return model === undefined ? {} : { instanceId: model.instanceId, model: model.model };
}

/** Resolves the Pi completion model from Labs settings, else the thread's Pi model, else server default. */
export function resolveDraftCompletionModel(input: {
  readonly serverSettings: Pick<
    ServerSettings,
    "draftCompletionModel" | "draftCompletionInstanceId"
  > | null;
  readonly selectedProviderDriver: string | null;
  readonly selectedModelSelection: Pick<ModelSelection, "instanceId" | "model">;
}): DraftCompletionModel | undefined {
  const configuredModel = input.serverSettings?.draftCompletionModel?.trim() ?? "";
  const configuredInstance = input.serverSettings?.draftCompletionInstanceId?.trim() ?? "";
  if (configuredModel !== "" && configuredInstance !== "") {
    return { instanceId: configuredInstance, model: configuredModel };
  }
  if (input.selectedProviderDriver === "pi" && input.selectedModelSelection.model.includes("/")) {
    return {
      instanceId: String(input.selectedModelSelection.instanceId),
      model: input.selectedModelSelection.model,
    };
  }
  return undefined;
}

/**
 * The suggestion while the run that produced it is the thread's latest completed run.
 * Mirrors apps/web/src/components/chat/usePromptSuggestion.ts.
 */
export function offeredPromptSuggestion<Suggestion extends { readonly runId: RunId }>(
  suggestion: Suggestion | null | undefined,
  latestRun: Parameters<typeof announcedRun>[0],
  runs: ReadonlyArray<OrchestrationV2Run>,
): Suggestion | null {
  const run = announcedRun(latestRun ?? null, runs);
  const skippedUnseenRun =
    latestRun != null &&
    run?.runId !== latestRun.runId &&
    !runs.some(
      (candidate) =>
        candidate.id === latestRun.runId &&
        candidate.status === "cancelled" &&
        candidate.startedAt === null,
    );
  return suggestion &&
    !skippedUnseenRun &&
    run?.runId === suggestion.runId &&
    run.status === "completed"
    ? suggestion
    : null;
}

const keepStartAndEnd = (text: string, maxChars: number) => {
  if (text.length <= maxChars) return text;
  const separator = "\n…\n";
  const head = Math.ceil((maxChars - separator.length) / 2);
  const tail = Math.floor((maxChars - separator.length) / 2);
  return `${text.slice(0, head)}${separator}${text.slice(-tail)}`;
};

/** The user and assistant messages among a thread's turn items, oldest first. */
export function turnItemMessages(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ThreadCompletionMessage[] {
  return items.flatMap(({ item }): ThreadCompletionMessage[] =>
    item.type === "user_message"
      ? [{ role: "user", text: item.text, runId: item.runId, streaming: false }]
      : item.type === "assistant_message"
        ? [
            {
              role: "assistant",
              text: item.text,
              runId: item.runId,
              streaming: item.streaming,
            },
          ]
        : [],
  );
}

/**
 * The latest finished answer, its run's user message, and up to six earlier messages, oldest first.
 * A run started by a subagent or schedule has no user message; earlier assistant entries keep only
 * each run's final answer.
 */
export function latestExchange(messages: ReadonlyArray<ThreadCompletionMessage>) {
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
  const before = assistantIndex === -1 ? [] : messages.slice(0, assistantIndex);
  const finalAnswer = new Map<string, ThreadCompletionMessage>();
  for (const message of [...before, assistant]) {
    if (message?.role === "assistant" && message.runId !== null) {
      finalAnswer.set(message.runId, message);
    }
  }
  const earlier = before.filter(
    (message) =>
      message !== user &&
      !message.streaming &&
      message.text.trim() !== "" &&
      (message.role === "user" ||
        message.runId === null ||
        finalAnswer.get(message.runId) === message),
  );
  return {
    lastUser: user?.text,
    lastAssistant: assistant?.text,
    earlier: earlier.slice(-EARLIER_MESSAGES),
  };
}

/** Context for `server.completeDraft` from `latestExchange`, cut to the extension's limits. */
export function draftCompletionContext({
  lastUser,
  lastAssistant,
  earlier,
}: ReturnType<typeof latestExchange>): DraftCompletionContext {
  const recent = earlier.flatMap((message): NonNullable<DraftCompletionContext["recent"]> => {
    const text = message.text.trim().slice(0, EARLIER_MESSAGE_CHARS);
    return text === "" ? [] : [{ role: message.role, text }];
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
}

/** Stable exchange key for quick-reply caching and dismissal; null until `expectedRunId`'s assistant message settles. */
export function quickReplyExchangeKey(
  messages: ReadonlyArray<ThreadCompletionMessage>,
  exchange: ReturnType<typeof latestExchange>,
  expectedRunId?: RunId | null,
): string | null {
  const lastAssistant = exchange.lastAssistant?.trim() ?? "";
  if (lastAssistant.length === 0) return null;
  const lastAssistantMessage = messages.findLast(
    (message) => message.role === "assistant" && !message.streaming,
  );
  if (
    expectedRunId != null &&
    lastAssistantMessage?.runId != null &&
    lastAssistantMessage.runId !== expectedRunId
  ) {
    return null;
  }
  return `${lastAssistantMessage?.runId ?? ""}:${lastAssistant.length}:${lastAssistant.slice(0, 64)}:${lastAssistant.slice(-64)}:${exchange.lastUser?.length ?? 0}:${exchange.earlier.length}`;
}

function stripFencedCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?(?:```|$)/g, "\n");
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
    .replace(/^\s*(?:#{1,6}\s+|>\s+)+/, "")
    .replace(LIST_ITEM_PATTERN, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateAtWordBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars - 1).trimEnd();
  const lastSpace = slice.lastIndexOf(" ");
  const cut =
    lastSpace >= Math.floor(maxChars * 0.55) ? slice.slice(0, lastSpace).trimEnd() : slice;
  return `${cut}…`;
}

function hasReadableWords(text: string): boolean {
  return /[a-zA-Z0-9\u00C0-\u024F]{3}/.test(text);
}

function extractLastQuestionSentence(text: string): string | null {
  // Mask query-string `?` inside URLs with `_` (not whitespace) so `.?` never becomes a sentence break.
  const withoutUrlQueries = text.replace(/https?:\/\/[^\s)"'”’\]]+/g, (url) =>
    url.replace(/\?(?=.)/g, "_"),
  );
  let end = -1;
  for (let index = withoutUrlQueries.length - 1; index >= 0; index -= 1) {
    if (withoutUrlQueries[index] !== "?") continue;
    const next = withoutUrlQueries[index + 1];
    if (next === undefined || /[\s"'”’)\]]/.test(next)) {
      end = next !== undefined && /["'”’]/.test(next) ? index + 2 : index + 1;
      break;
    }
  }
  if (end === -1) return null;

  const before = withoutUrlQueries.slice(0, end);
  let start = 0;
  for (let index = before.length - 2; index >= 0; index -= 1) {
    const ch = before[index];
    if (ch === "\n") {
      start = index + 1;
      break;
    }
    if ((ch === "." || ch === "!" || ch === "?") && /\s/.test(before[index + 1] ?? "")) {
      start = index + 2;
      break;
    }
  }
  const candidate = stripInlineMarkdown(text.slice(start, end));
  return hasReadableWords(candidate) ? truncateAtWordBoundary(candidate, MAX_HEADLINE_CHARS) : null;
}

/**
 * Scans the latest assistant message for a concise closing question or decision prompt
 * (max 140 chars) to display above quick-reply options.
 */
export function extractAssistantPromptHeadline(
  lastAssistant: string | null | undefined,
): string | null {
  if (!lastAssistant) return null;
  const cleaned = stripFencedCodeBlocks(lastAssistant).trim();
  if (cleaned.length === 0) return null;

  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return null;

  const tail = lines.slice(-TRAILING_LINES_TO_SCAN);

  for (let index = tail.length - 1; index >= 0; index -= 1) {
    const line = tail[index];
    if (!line || !line.includes("?")) continue;
    const question = extractLastQuestionSentence(line);
    if (question !== null) return question;
  }

  let listCount = 0;
  let introIndex = tail.length - 1;
  while (introIndex >= 0 && LIST_ITEM_PATTERN.test(tail[introIndex] ?? "")) {
    listCount += 1;
    introIndex -= 1;
  }
  if (listCount >= 2 && introIndex >= 0) {
    const intro = stripInlineMarkdown(tail[introIndex] ?? "");
    if (intro.endsWith(":") && intro.length <= MAX_HEADLINE_CHARS && hasReadableWords(intro)) {
      return intro;
    }
  }

  return null;
}

function dedupeKeyForPrompt(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?,;:]+$/g, "")
    .trim();
}

function formatQuickReplyLabel(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, " ").trim();
  const withoutTrailingPunctuation = singleLine.replace(/[.,;:]+$/g, "").trim();
  return withoutTrailingPunctuation.length > 0 ? withoutTrailingPunctuation : singleLine;
}

/**
 * Cleans and deduplicates up to 3 completion strings into quick-reply chips.
 * Marks index 0 as `recommended` when at least 2 options exist.
 */
export function formatQuickReplyOptions(
  completions: ReadonlyArray<string>,
): ReadonlyArray<QuickReplyOption> {
  const uniquePrompts: string[] = [];
  const seenKeys = new Set<string>();

  for (const raw of completions) {
    const prompt = raw.replace(/\r\n/g, "\n").trim();
    if (prompt.length === 0) continue;
    const key = dedupeKeyForPrompt(prompt);
    if (key.length === 0 || seenKeys.has(key)) continue;
    seenKeys.add(key);
    uniquePrompts.push(prompt);
    if (uniquePrompts.length >= MAX_QUICK_REPLY_OPTIONS) break;
  }

  const markRecommended = uniquePrompts.length >= 2;
  return uniquePrompts.map((prompt, index) => ({
    id: `${index}:${dedupeKeyForPrompt(prompt)}`,
    label: formatQuickReplyLabel(prompt),
    prompt,
    recommended: markRecommended && index === 0,
  }));
}

/**
 * Coordinates programmatic quick-reply sending on mobile: flushes uncommitted native editor text
 * under the per-thread send lock first, aborts if the user typed/attached/switched threads in the
 * meantime, and only then applies the prompt and dispatches without a second native flush.
 */
export async function runQuickReplySend(input: {
  readonly prompt: string;
  readonly threadKey: string;
  readonly inFlightThreadIds: Set<string>;
  readonly flushNativeInput: () => Promise<void>;
  readonly canStillSendEmptyDraft: () => boolean;
  readonly applyPrompt: (prompt: string) => void;
  readonly dispatchWithoutFlush: () => Promise<void>;
}): Promise<boolean> {
  if (input.prompt.trim().length === 0 || input.inFlightThreadIds.has(input.threadKey)) {
    return false;
  }
  input.inFlightThreadIds.add(input.threadKey);
  try {
    await input.flushNativeInput();
  } catch {
    input.inFlightThreadIds.delete(input.threadKey);
    return false;
  }
  if (!input.canStillSendEmptyDraft()) {
    input.inFlightThreadIds.delete(input.threadKey);
    return false;
  }
  input.applyPrompt(input.prompt);
  // Release synchronously before dispatchWithoutFlush re-acquires the same lock with skipFlush.
  input.inFlightThreadIds.delete(input.threadKey);
  await input.dispatchWithoutFlush();
  return true;
}
