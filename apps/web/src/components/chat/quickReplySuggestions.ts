// Fork: pure headline extraction and pill formatting for clickable autocomplete reply suggestions.

export interface QuickReplyOption {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly recommended: boolean;
}

const MAX_HEADLINE_CHARS = 140;
const MAX_QUICK_REPLY_OPTIONS = 3;
const TRAILING_LINES_TO_SCAN = 10;

const LIST_ITEM_PATTERN = /^\s*(?:[-*•]|\d+[.)]|[a-zA-Z][.)])\s+/;

/** Strips fenced code blocks so `?` in snippets never masquerades as a prompt question. */
function stripFencedCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?(?:```|$)/g, "\n");
}

/** Unwraps common inline Markdown wrappers into clean plain copy for display. */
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

/** Extracts the last sentence ending in `?` from `text`, ignoring URL query strings. */
function extractLastQuestionSentence(text: string): string | null {
  // Mask query-string `?` inside URLs without shifting character positions or masking trailing sentence punctuation.
  const withoutUrlQueries = text.replace(/https?:\/\/[^\s)"'”’\]]+/g, (url) =>
    url.replace(/\?(?=.)/g, " "),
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
  // Find the nearest sentence boundary before the question mark.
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

  // First pass: find the last question sentence near the end of the reply.
  for (let index = tail.length - 1; index >= 0; index -= 1) {
    const line = tail[index];
    if (!line || !line.includes("?")) continue;
    const question = extractLastQuestionSentence(line);
    if (question !== null) return question;
  }

  // Second pass: if the reply ends with an options list, surface its short intro prompt line.
  let listCount = 0;
  let introIndex = tail.length - 1;
  while (introIndex >= 0 && LIST_ITEM_PATTERN.test(tail[introIndex] ?? "")) {
    listCount += 1;
    introIndex -= 1;
  }
  if (listCount >= 2 && introIndex >= 0) {
    const introRaw = tail[introIndex] ?? "";
    const intro = stripInlineMarkdown(introRaw);
    if (intro.endsWith(":") && intro.length <= MAX_HEADLINE_CHARS && hasReadableWords(intro)) {
      return intro;
    }
  }

  return null;
}

function normalizePromptText(raw: string): string {
  return raw.replace(/\r\n/g, "\n").trim();
}

function dedupeKeyForPrompt(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?,;:]+$/g, "")
    .trim();
}

function formatPillLabel(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, " ").trim();
  const withoutTrailingPunctuation = singleLine.replace(/[.,;:]+$/g, "").trim();
  return withoutTrailingPunctuation.length > 0 ? withoutTrailingPunctuation : singleLine;
}

/**
 * Cleans and deduplicates up to 3 completion strings into quick-reply option items.
 * Marks index 0 as `recommended` when at least 2 options exist.
 */
export function formatQuickReplyOptions(
  completions: ReadonlyArray<string>,
): ReadonlyArray<QuickReplyOption> {
  const uniquePrompts: string[] = [];
  const seenKeys = new Set<string>();

  for (const raw of completions) {
    const prompt = normalizePromptText(raw);
    if (prompt.length === 0) continue;
    const key = dedupeKeyForPrompt(prompt);
    if (key.length === 0 || seenKeys.has(key)) continue;
    seenKeys.add(key);
    uniquePrompts.push(prompt);
    if (uniquePrompts.length >= MAX_QUICK_REPLY_OPTIONS) break;
  }

  const markRecommended = uniquePrompts.length >= 2;
  return uniquePrompts.map((prompt, index) => ({
    id: `${index}:${dedupeKeyForPrompt(prompt).slice(0, 48)}`,
    label: formatPillLabel(prompt),
    prompt,
    recommended: markRecommended && index === 0,
  }));
}
