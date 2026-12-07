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

/** Returns the same value when nothing in it is cut. `imagesOnly` leaves every string whole. */
function trimValue(value: unknown, imagesOnly: boolean, depth = 0): unknown {
  if (typeof value === "string") {
    if (imagesOnly || value.length <= TRIM_ABOVE_CHARACTERS) return value;
    // The end of encoded bytes tells a reader nothing.
    return ENCODED_DATA.test(value)
      ? `[${count(value.length)} characters of encoded data removed to save space]`
      : keepEnd(value);
  }
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((entry: unknown) => {
      const trimmed = trimValue(entry, imagesOnly, depth + 1);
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
  const entries = Object.entries(value).map(([key, entry]): [string, unknown] => {
    const trimmed = trimValue(entry, imagesOnly, depth + 1);
    changed ||= trimmed !== entry;
    return [key, trimmed];
  });
  // Assigning a parsed "__proto__" key would set the prototype and drop the field.
  return changed ? Object.fromEntries(entries) : value;
}

/**
 * Whether clients and attachment retention read the same from a tool's output as before. A cut
 * can also bring a field into the reader's size budget, and a link that was never shown counts.
 */
function keepsToolMetadata(toolName: string | null, before: unknown, after: unknown): boolean {
  const read = (output: unknown) =>
    JSON.stringify([
      compactDynamicToolOutput(output, toolName) ?? null,
      previewRecordingIdFromToolItem({ toolName, output }) ?? null,
    ]);
  return read(before) === read(after);
}

export interface TrimmedToolOutput {
  readonly output: unknown;
  /** Set when the cut removed the text that marked a command as failed. */
  readonly outputIndicatesFailure?: true;
}

/**
 * The chat shows an inline item's output itself: a rendered page, an MCP app, a sent message. The
 * one exception is an image the agent viewed, which the chat draws from the file at
 * `viewedImagePath`; the copy in the output only backs the item's detail view.
 */
function isViewedImage(item: { readonly [key: string]: unknown }, toolName: string | null) {
  const read = compactDynamicToolOutput(item.output, toolName);
  return (
    typeof item.viewedImagePath === "string" &&
    // The chat requests no file for a read that failed.
    item.status !== "failed" &&
    Object.keys(read ?? {}).every((field) => field === "isError")
  );
}

/**
 * The smaller output a stored tool item keeps once its thread is past retention, or undefined
 * when it stays as it is. Long strings keep their end, images go, and what a client reads from
 * the output stays the same. An `inline` row loses only the stored copy of a viewed image.
 */
export function trimToolOutput(
  item: { readonly [key: string]: unknown },
  inline = false,
): TrimmedToolOutput | undefined {
  if (item.type === "dynamic_tool") {
    const toolName = typeof item.toolName === "string" ? item.toolName : null;
    if (inline && !isViewedImage(item, toolName)) return undefined;
    const trimmed = trimValue(item.output, inline);
    if (trimmed === item.output) return undefined;
    return keepsToolMetadata(toolName, item.output, trimmed) ? { output: trimmed } : undefined;
  }
  const output = item.output;
  if (
    inline ||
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
  // Without an exit code the text decides whether the command failed, read at its start and end.
  // A cut can lose a hint, which the flag then carries; the start is the fallback should the
  // kept end ever read differently.
  for (const kept of [keepEnd(output), keepStart(output)]) {
    if (commandIndicatesFailure({ ...command, output: kept }) === failed) return { output: kept };
    if (failed) return { output: kept, outputIndicatesFailure: true };
  }
  return undefined;
}

/** `trimToolOutput` for an item as stored: the JSON that replaces its `output`, if any. */
export function trimStoredToolOutput(
  payloadJson: string,
  inline: boolean,
): { readonly outputJson: string; readonly outputIndicatesFailure: boolean } | undefined {
  let item: unknown;
  try {
    item = JSON.parse(payloadJson);
  } catch {
    return undefined;
  }
  const trimmed = Predicate.isObject(item) ? trimToolOutput(item, inline) : undefined;
  return trimmed === undefined
    ? undefined
    : {
        outputJson: JSON.stringify(trimmed.output),
        outputIndicatesFailure: trimmed.outputIndicatesFailure === true,
      };
}
