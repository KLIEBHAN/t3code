import { assert, it } from "@effect/vitest";
import { commandIndicatesFailure } from "@t3tools/shared/toolOutput";

import { KEPT_OUTPUT_CHARACTERS, trimToolOutput } from "./trimToolOutput.ts";

const LONG = 20_000;
const lines = (label: string, characters: number) =>
  Array.from({ length: Math.ceil(characters / 10) }, (_, index) =>
    `${label}${String(index).padStart(8, "0")}`.slice(0, 9),
  ).join("\n");

const command = (output: string, extra: Record<string, unknown> = {}) => ({
  type: "command_execution",
  input: "make test",
  output,
  ...extra,
});

const tool = (output: unknown, toolName = "read") => ({ type: "dynamic_tool", toolName, output });

it("keeps the end of a long command output and says how much went", () => {
  const output = lines("l", LONG);
  const trimmed = trimToolOutput(command(output, { exitCode: 0 }));

  assert.deepEqual(trimmed, {
    output: `[${(output.length - KEPT_OUTPUT_CHARACTERS).toLocaleString("en-US")} earlier characters removed to save space]\n${output.slice(-KEPT_OUTPUT_CHARACTERS)}`,
  });
});

it("leaves short output, other item types, and early Claude envelopes alone", () => {
  assert.isUndefined(trimToolOutput(command(lines("l", KEPT_OUTPUT_CHARACTERS))));
  assert.isUndefined(trimToolOutput({ type: "reasoning", text: lines("l", LONG) }));
  assert.isUndefined(
    trimToolOutput(
      command(JSON.stringify({ stdout: lines("l", LONG), stderr: "", interrupted: false })),
    ),
  );
  assert.isUndefined(trimToolOutput(tool("short")));
});

it("a command without an exit code stays failed or successful", () => {
  // The hint at the start is cut away, so the flag has to carry the failure.
  const failed = command(`bash: foo: command not found\n${lines("l", LONG)}`);
  const trimmedFailed = trimToolOutput(failed);
  assert.isTrue(commandIndicatesFailure(failed));
  assert.isTrue(trimmedFailed?.outputIndicatesFailure);
  assert.notInclude(String(trimmedFailed?.output), "command not found");

  // The last 32 KB decide as well, so a hint at the end stays in the kept end by itself.
  const failedAtEnd = command(`${lines("l", 40_000)}\nlast run finished with exit code 2`);
  const trimmedAtEnd = trimToolOutput(failedAtEnd);
  assert.isTrue(commandIndicatesFailure(failedAtEnd));
  const keptEnd = String(trimmedAtEnd?.output);
  assert.isUndefined(trimmedAtEnd?.outputIndicatesFailure);
  assert.isTrue(commandIndicatesFailure({ output: keptEnd }));
  assert.include(keptEnd, "last run finished with exit code 2");
  assert.include(keptEnd, "earlier characters removed to save space");

  const succeeded = command(lines("l", 40_000));
  const trimmedSucceeded = trimToolOutput(succeeded);
  assert.isFalse(commandIndicatesFailure(succeeded));
  assert.isUndefined(trimmedSucceeded?.outputIndicatesFailure);
  assert.isFalse(commandIndicatesFailure({ output: String(trimmedSucceeded?.output) }));
});

it("replaces images in tool output and keeps the end of long text", () => {
  const text = lines("t", LONG);
  const trimmed = trimToolOutput(
    tool({
      content: [
        { type: "text", text: "Read image file [image/png]" },
        { type: "image", mimeType: "image/png", data: "iVBORw0KGgo".repeat(2000) },
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "/9j/4AAQ" } },
        { type: "text", text },
      ],
      structuredContent: { width: 1160, screenshot: { mimeType: "image/png" } },
    }),
  );

  assert.deepEqual(trimmed, {
    output: {
      content: [
        { type: "text", text: "Read image file [image/png]" },
        { type: "text", text: "[image/png image removed to save space]" },
        { type: "text", text: "[image/jpeg image removed to save space]" },
        {
          type: "text",
          text: `[${(text.length - KEPT_OUTPUT_CHARACTERS).toLocaleString("en-US")} earlier characters removed to save space]\n${text.slice(-KEPT_OUTPUT_CHARACTERS)}`,
        },
      ],
      structuredContent: { width: 1160, screenshot: { mimeType: "image/png" } },
    },
  });
});

it("drops encoded data whole and trims a plain string output", () => {
  assert.deepEqual(trimToolOutput(tool({ blob: "QUJD".repeat(5000) })), {
    output: { blob: "[20,000 characters of encoded data removed to save space]" },
  });
  // Only a string that is encoded data throughout goes whole.
  const log = `${"QUJD".repeat(500)}\n${lines("t", LONG)}`;
  assert.isTrue(String(trimToolOutput(tool(log))?.output).endsWith(log.slice(-100)));
  const text = lines("t", LONG);
  assert.equal(
    trimToolOutput(tool(text))?.output,
    `[${(text.length - KEPT_OUTPUT_CHARACTERS).toLocaleString("en-US")} earlier characters removed to save space]\n${text.slice(-KEPT_OUTPUT_CHARACTERS)}`,
  );
});

it("leaves a tool output whole when the cut would lose what clients read from it", () => {
  const result = JSON.stringify({ threadId: "thread-1", note: lines("n", 8000) });
  const linked = tool(
    { content: [{ type: "text", text: result }] },
    "mcp__t3-code__t3_thread_send",
  );
  assert.isUndefined(trimToolOutput(linked));

  // The same link read from structuredContent survives the cut of the text copy.
  const structured = tool(
    { content: [{ type: "text", text: result }], structuredContent: { threadId: "thread-1" } },
    "mcp__t3-code__t3_thread_send",
  );
  assert.deepEqual(Object.keys(Object(trimToolOutput(structured)?.output)), [
    "content",
    "structuredContent",
  ]);

  // A cut must not bring a link into the reader's size budget that was never shown.
  const hidden = tool(
    {
      content: [
        { type: "text", text: lines("n", LONG) },
        { type: "text", text: '{"threadId":"thread-1"}' },
      ],
    },
    "mcp__t3-code__t3_thread_send",
  );
  assert.isUndefined(trimToolOutput(hidden));
});

it("keeps a field named __proto__ that JSON carried", () => {
  const output: unknown = JSON.parse(
    `{"__proto__":{"kept":true},"text":${JSON.stringify(lines("t", LONG))}}`,
  );
  const trimmed = JSON.stringify(trimToolOutput(tool(output))?.output);
  assert.include(trimmed, '"__proto__":{"kept":true}');
  assert.include(trimmed, "earlier characters removed to save space");
});

it("an inline item loses only the stored copy of an image the agent viewed", () => {
  const image = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo".repeat(2000) };
  const text = lines("t", LONG);
  const viewed = {
    ...tool({ content: [image, { type: "text", text }] }),
    viewedImagePath: "/tmp/a.png",
  };

  // The chat draws it from the file; the long text beside it is left whole.
  assert.deepEqual(trimToolOutput(viewed, true), {
    output: {
      content: [
        { type: "text", text: "[image/png image removed to save space]" },
        { type: "text", text },
      ],
    },
  });
  // Anything else inline is what the chat shows: a sent message, a delegated task, a command.
  const sent = { content: [{ type: "text", text: '{"sentMessage":"Here it is"}' }, image] };
  assert.isUndefined(trimToolOutput(tool(sent, "mcp__t3-code__send_to_user"), true));
  assert.isUndefined(trimToolOutput({ ...tool(sent), viewedImagePath: "/tmp/a.png" }, true));
  assert.isUndefined(
    trimToolOutput(tool({ content: [image] }, "mcp__t3-code__delegate_task"), true),
  );
  assert.isUndefined(trimToolOutput(command(text), true));
  assert.isUndefined(trimToolOutput({ ...viewed, status: "failed" }, true));
});
