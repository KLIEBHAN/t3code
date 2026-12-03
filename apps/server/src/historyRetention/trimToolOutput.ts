import {
  commandIndicatesFailure,
  compactDynamicToolOutput,
  previewRecordingIdFromToolItem,
  readToolOutputImage,
} from "@t3tools/shared/toolOutput";
import * as Predicate from "effect/Predicate";

/** How much of a long output string stays. */
export const KEPT_OUTPUT_CHARACTERS = 4096;
// Cutting a string barely over the limit saves less than its note costs to read.
const TRIM_ABOVE_CHARACTERS = KEPT_OUTPUT_CHARACTERS + 1024;
const MAX_DEPTH = 32;
const ENCODED_DATA = /^[A-Za-z0-9+/_=-]+$/;

const count = (characters: number) => characters.toLocaleString("en-US");

// The notes must not read as a failed command (toolOutputIndicatesFailure) or as inline work
// output (ProjectionStore's INLINE_WORK_OUTPUT), so they avoid those words.
function keepEnd(text: string): string {
  let start = text.length - KEPT_OUTPUT_CHARACTERS;
  const first = text.charCodeAt(start);
  if (first >= 0xdc00 && first <= 0xdfff) start += 1;
  return `[${count(start)} earlier characters removed to save space]\n${text.slice(start)}`;
}

function keepStart(text: string): string {
  let end = KEPT_OUTPUT_CHARACTERS;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}\n[${count(text.length - end)} later characters removed to save space]`;
}

/** Returns the same value when nothing in it is long enough to cut. */
function trimValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    if (value.length <= TRIM_ABOVE_CHARACTERS) return value;
    // The end of encoded bytes tells a reader nothing.
    return ENCODED_DATA.test(value.slice(0, 1024))
      ? `[${count(value.length)} characters of encoded data removed to save space]`
      : keepEnd(value);
  }
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((entry: unknown) => {
      const trimmed = trimValue(entry, depth + 1);
      changed ||= trimmed !== entry;
      return trimmed;
    });
    return changed ? next : value;
  }
  if (!Predicate.isObject(value)) return value;
  const image = readToolOutputImage(value);
  if (image?.data !== undefined) {
    return { type: "text", text: `[${image.mimeType} image removed to save space]` };
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const trimmed = trimValue(entry, depth + 1);
    changed ||= trimmed !== entry;
    next[key] = trimmed;
  }
  return changed ? next : value;
}

/** Whether every field clients and attachment retention read from a tool's output survived. */
function keepsToolMetadata(toolName: string | null, before: unknown, after: unknown): boolean {
  const kept = compactDynamicToolOutput(before, toolName);
  const left = compactDynamicToolOutput(after, toolName);
  if (kept?.isError !== left?.isError) return false;
  const leftFields = new Map(Object.entries(left ?? {}));
  const sameFields = Object.entries(kept ?? {}).every(
    ([key, field]) => JSON.stringify(field) === JSON.stringify(leftFields.get(key)),
  );
  const recording = previewRecordingIdFromToolItem({ toolName, output: before });
  return (
    sameFields &&
    (recording === undefined ||
      recording === previewRecordingIdFromToolItem({ toolName, output: after }))
  );
}

export interface TrimmedToolOutput {
  readonly output: unknown;
  /** Set when the cut removed the text that marked a command as failed. */
  readonly outputIndicatesFailure?: true;
}

/**
 * The smaller output a stored `command_execution` or `dynamic_tool` item keeps once its thread
 * has been settled for the retention period, or undefined when the item stays as it is. Long
 * strings keep their end, images go, and whatever a client reads from the output stays the same.
 */
export function trimToolOutput(item: {
  readonly [key: string]: unknown;
}): TrimmedToolOutput | undefined {
  if (item.type === "dynamic_tool") {
    const trimmed = trimValue(item.output);
    if (trimmed === item.output) return undefined;
    const toolName = typeof item.toolName === "string" ? item.toolName : null;
    return keepsToolMetadata(toolName, item.output, trimmed) ? { output: trimmed } : undefined;
  }
  const output = item.output;
  if (
    item.type !== "command_execution" ||
    typeof output !== "string" ||
    output.length <= TRIM_ABOVE_CHARACTERS ||
    // commandItemOutput decodes early Claude rows from this envelope; a cut would break it.
    output.trimStart().startsWith('{"stdout"')
  ) {
    return undefined;
  }
  const command = {
    exitCode: typeof item.exitCode === "number" ? item.exitCode : undefined,
    outputIndicatesFailure: item.outputIndicatesFailure === true,
    output,
  };
  const failed = commandIndicatesFailure(command);
  // Without an exit code the text decides whether the command failed, and only its start is
  // read. The end can hold a hint the start lacked; the start cannot.
  for (const kept of [keepEnd(output), keepStart(output)]) {
    if (commandIndicatesFailure({ ...command, output: kept }) === failed) return { output: kept };
    if (failed) return { output: kept, outputIndicatesFailure: true };
  }
  return undefined;
}

/** `trimToolOutput` for an item as stored: the JSON that replaces its `output`, if any. */
export function trimStoredToolOutput(
  payloadJson: string,
): { readonly outputJson: string; readonly outputIndicatesFailure: boolean } | undefined {
  let item: unknown;
  try {
    item = JSON.parse(payloadJson);
  } catch {
    return undefined;
  }
  const trimmed = Predicate.isObject(item) ? trimToolOutput(item) : undefined;
  return trimmed === undefined
    ? undefined
    : {
        outputJson: JSON.stringify(trimmed.output),
        outputIndicatesFailure: trimmed.outputIndicatesFailure === true,
      };
}
