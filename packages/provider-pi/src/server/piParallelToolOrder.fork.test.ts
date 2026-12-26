// oxlint-disable effecttsgo/node-builtin-import -- Tests the Pi extension script against real local files and Pi's built-in read tool.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import { assert, describe, it } from "@effect/vitest";

import { mcpExtensionScript } from "./mcpBridge.testkit.ts";

interface HarnessTool {
  readonly name: string;
  readonly executionMode?: string;
  readonly execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{
    readonly content: ReadonlyArray<{
      readonly type: string;
      readonly text?: string;
      readonly data?: string;
      readonly mimeType?: string;
    }>;
    readonly isError?: boolean;
  }>;
}

type HookHandler = (...args: ReadonlyArray<unknown>) => unknown;

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

async function loadParallelOrderHarness(
  options: {
    readonly withMcp?: boolean;
    readonly modern?: boolean;
    readonly readIsBuiltin?: boolean;
    readonly autoResizeImages?: boolean;
    readonly onMcpCall?: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<unknown> | unknown;
  } = {},
) {
  const withMcp = options.withMcp ?? true;
  const handlers = new Map<string, HookHandler>();
  const tools: HarnessTool[] = [];
  const mcpCalls: Array<{ readonly name: string; readonly args: Record<string, unknown> }> = [];
  let activeTools = ["read"];
  const catalog = [
    {
      name: "html_preview",
      description: "Preview an HTML file.",
      inputSchema: { type: "object", properties: { path: { type: "string" } } },
    },
    {
      name: "html_render",
      description: "Render an HTML file into the thread.",
      inputSchema: { type: "object", properties: { path: { type: "string" } } },
    },
    {
      name: "preview_snapshot",
      description: "Inspect the collaborative browser.",
      inputSchema: { type: "object", properties: {} },
    },
  ];
  const readSourceInfo =
    options.readIsBuiltin === false
      ? { source: "local", path: "/custom/remote-read.ts" }
      : { source: "builtin", path: "<builtin:read>" };

  await mcpExtensionScript.runInNewContext({
    process: {
      env: withMcp
        ? {
            T3_MCP_URL: "http://fixture.invalid/mcp",
            T3_MCP_BEARER_TOKEN: "fixture-token",
            T3_PI_MCP_EXTENSION_PATH: "/fixture/pi-t3-extension.ts",
          }
        : {},
    },
    AbortSignal,
    Buffer,
    NodeCrypto,
    NodeFSP,
    NodePath,
    createReadToolDefinition,
    Type: { Unsafe: (schema: unknown) => schema },
    fetch: async (_url: string, transport: { body: string; signal?: AbortSignal }) => {
      transport.signal?.throwIfAborted();
      const request = JSON.parse(transport.body) as {
        id: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      let result: unknown = {};
      if (request.method === "tools/list") {
        result = { tools: catalog };
      } else if (request.method === "tools/call") {
        const name = request.params?.name ?? "";
        const args = request.params?.arguments ?? {};
        mcpCalls.push({ name, args });
        result =
          options.onMcpCall !== undefined
            ? await options.onMcpCall(name, args)
            : { content: [{ type: "text", text: `ok:${name}` }] };
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
        headers: { "content-type": "application/json" },
      });
    },
    pi: {
      on: (name: string, handler: HookHandler) => handlers.set(name, handler),
      registerCommand: () => {},
      registerTool: (tool: HarnessTool) => {
        const idx = tools.findIndex((existing) => existing.name === tool.name);
        if (idx === -1) tools.push(tool);
        else tools[idx] = tool;
        if (!activeTools.includes(tool.name)) activeTools = [...activeTools, tool.name];
      },
      getActiveTools: () => activeTools,
      setActiveTools: (names: string[]) => {
        activeTools = names;
      },
      getAllTools: () => [
        { name: "read", sourceInfo: readSourceInfo },
        ...tools.map((tool) => ({
          name: tool.name,
          sourceInfo: { source: "extension", path: "/fixture/pi-t3-extension.ts" },
        })),
      ],
      getSettings: () =>
        options.autoResizeImages === undefined
          ? {}
          : { images: { autoResize: options.autoResizeImages } },
      ...(options.modern
        ? {
            registerMcpServer: () => {},
            unregisterMcpServer: () => {},
          }
        : {}),
    },
  });

  const emitMessageEnd = (calls: ReadonlyArray<{ readonly id: string; readonly name: string }>) =>
    handlers.get("message_end")!({
      message: {
        role: "assistant",
        content: calls.map((call) => ({ type: "toolCall", id: call.id, name: call.name })),
      },
    });

  const emitToolResult = (
    event: {
      readonly toolCallId: string;
      readonly toolName: string;
      readonly input: Record<string, unknown>;
      readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
      readonly isError: boolean;
      readonly parentToolCallId?: string;
    },
    ctx: { readonly cwd: string; readonly signal?: AbortSignal },
  ) =>
    handlers.get("tool_result")!(event, ctx) as Promise<
      | {
          readonly content?: ReadonlyArray<{
            readonly type: string;
            readonly text?: string;
            readonly data?: string;
            readonly mimeType?: string;
          }>;
          readonly details?: unknown;
          readonly structuredContent?: unknown;
          readonly isError?: boolean;
        }
      | undefined
    >;

  const emitToolExecutionEnd = (toolCallId: string, parentToolCallId?: string) =>
    handlers.get("tool_execution_end")!({
      toolCallId,
      ...(parentToolCallId === undefined ? {} : { parentToolCallId }),
    });

  return {
    handlers,
    tools,
    mcpCalls,
    emitMessageEnd,
    emitToolResult,
    emitToolExecutionEnd,
  };
}

describe("Pi parallel tool ordering (fork)", () => {
  it("retries a built-in read ENOENT after an earlier writer in the same turn creates a text or image file", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-parallel-read-"));
    try {
      for (const withMcp of [true, false]) {
        const harness = await loadParallelOrderHarness({ withMcp, modern: true });
        const txtPath = NodePath.join(dir, `note-${withMcp}.txt`);
        const pngPath = NodePath.join(dir, `shot-${withMcp}.png`);

        harness.emitMessageEnd([
          { id: "bash-1", name: "bash" },
          { id: "read-txt", name: "read" },
          { id: "read-png", name: "read" },
        ]);

        let settledCount = 0;
        const txtRetry = harness
          .emitToolResult(
            {
              toolCallId: "read-txt",
              toolName: "read",
              input: { path: txtPath, offset: 2, limit: 1 },
              content: [
                { type: "text", text: `ENOENT: no such file or directory, access '${txtPath}'` },
              ],
              isError: true,
            },
            { cwd: dir },
          )
          .then((res) => {
            settledCount++;
            return res;
          });
        const pngRetry = harness
          .emitToolResult(
            {
              toolCallId: "read-png",
              toolName: "read",
              input: { path: pngPath },
              content: [
                { type: "text", text: `ENOENT: no such file or directory, access '${pngPath}'` },
              ],
              isError: true,
            },
            { cwd: dir },
          )
          .then((res) => {
            settledCount++;
            return res;
          });

        // Neither read resolves while bash-1 is still running.
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(settledCount, 0);

        await NodeFSP.writeFile(txtPath, "line-1\nhello-after-bash\nline-3\n");
        await NodeFSP.writeFile(pngPath, TINY_PNG);
        await harness.emitToolResult(
          {
            toolCallId: "bash-1",
            toolName: "bash",
            input: { command: "create files" },
            content: [{ type: "text", text: "done" }],
            isError: false,
          },
          { cwd: dir },
        );

        const [txtResult, pngResult] = await Promise.all([txtRetry, pngRetry]);
        assert.equal(txtResult?.isError, false);
        assert.include(txtResult?.content?.[0]?.text ?? "", "hello-after-bash");
        assert.notInclude(txtResult?.content?.[0]?.text ?? "", "line-1");
        assert.include(String(txtResult?.structuredContent ?? ""), "hello-after-bash");

        assert.equal(pngResult?.isError, false);
        assert.equal(pngResult?.content?.[1]?.type, "image");
        assert.equal(pngResult?.content?.[1]?.mimeType, "image/png");
        assert.deepEqual(
          (pngResult?.structuredContent as { type?: string; mimeType?: string } | undefined)?.type,
          "image",
        );
      }
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("preserves ENOENT when the file still does not exist, and skips retry for non-racing, non-builtin, non-ENOENT, or nested reads", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-parallel-skip-"));
    try {
      const harness = await loadParallelOrderHarness({ modern: true });
      const missingPath = NodePath.join(dir, "still-missing.txt");

      // Reader before writer: never waits or retries.
      harness.emitMessageEnd([
        { id: "read-before", name: "read" },
        { id: "bash-after", name: "bash" },
      ]);
      assert.isUndefined(
        await harness.emitToolResult(
          {
            toolCallId: "read-before",
            toolName: "read",
            input: { path: missingPath },
            content: [{ type: "text", text: "ENOENT: no such file or directory" }],
            isError: true,
          },
          { cwd: dir },
        ),
      );
      harness.handlers.get("turn_end")!();

      // Writer finishes without creating the file -> retry fails cleanly, original ENOENT stays.
      harness.emitMessageEnd([
        { id: "write-1", name: "write" },
        { id: "read-missing", name: "read" },
        { id: "read-eacces", name: "read" },
        { id: "read-ok", name: "read" },
      ]);
      // Non-ENOENT, non-error, and nested calls do not wait on write-1.
      assert.isUndefined(
        await harness.emitToolResult(
          {
            toolCallId: "read-eacces",
            toolName: "read",
            input: { path: missingPath },
            content: [{ type: "text", text: "EACCES: permission denied" }],
            isError: true,
          },
          { cwd: dir },
        ),
      );
      assert.isUndefined(
        await harness.emitToolResult(
          {
            toolCallId: "read-ok",
            toolName: "read",
            input: { path: missingPath },
            content: [{ type: "text", text: "ok" }],
            isError: false,
          },
          { cwd: dir },
        ),
      );
      assert.isUndefined(
        await harness.emitToolResult(
          {
            toolCallId: "read-missing/1",
            parentToolCallId: "read-missing",
            toolName: "read",
            input: { path: missingPath },
            content: [{ type: "text", text: "ENOENT: no such file or directory" }],
            isError: true,
          },
          { cwd: dir },
        ),
      );

      // Blocked writer resolves via tool_execution_end without tool_result.
      harness.emitToolExecutionEnd("write-1");
      assert.isUndefined(
        await harness.emitToolResult(
          {
            toolCallId: "read-missing",
            toolName: "read",
            input: { path: missingPath },
            content: [{ type: "text", text: "ENOENT: no such file or directory" }],
            isError: true,
          },
          { cwd: dir },
        ),
      );

      // Replaced non-builtin read must not be retried against the local filesystem.
      const customReadPath = NodePath.join(dir, "exists.txt");
      await NodeFSP.writeFile(customReadPath, "local-content");
      const customHarness = await loadParallelOrderHarness({ readIsBuiltin: false });
      customHarness.emitMessageEnd([
        { id: "bash-1", name: "bash" },
        { id: "read-custom", name: "read" },
      ]);
      customHarness.emitToolExecutionEnd("bash-1");
      assert.isUndefined(
        await customHarness.emitToolResult(
          {
            toolCallId: "read-custom",
            toolName: "read",
            input: { path: customReadPath },
            content: [{ type: "text", text: "ENOENT: no such file or directory" }],
            isError: true,
          },
          { cwd: dir },
        ),
      );
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("marks html_render sequential while gating html_preview on earlier writers without serializing sibling previews", async () => {
    const events: string[] = [];
    const activePreviews: Array<() => void> = [];
    let maxConcurrentPreviews = 0;
    let inFlightPreviews = 0;
    let notifyPreviewStart: (() => void) | undefined;
    const waitForInFlightPreviews = (target: number) =>
      inFlightPreviews >= target
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const check = () => {
              if (inFlightPreviews >= target) {
                notifyPreviewStart = undefined;
                resolve();
              }
            };
            notifyPreviewStart = check;
          });

    const harness = await loadParallelOrderHarness({
      modern: true,
      onMcpCall: async (name, args) => {
        if (name === "html_preview") {
          events.push(`preview-start:${String(args.theme)}`);
          inFlightPreviews++;
          maxConcurrentPreviews = Math.max(maxConcurrentPreviews, inFlightPreviews);
          notifyPreviewStart?.();
          await new Promise<void>((resolve) => activePreviews.push(resolve));
          inFlightPreviews--;
          events.push(`preview-end:${String(args.theme)}`);
        } else {
          events.push(`call:${name}`);
        }
        return { content: [{ type: "text", text: "ok" }] };
      },
    });

    const publicRender = harness.tools.find((tool) => tool.name === "mcp__t3-code__html_render")!;
    const aliasRender = harness.tools.find((tool) => tool.name === "mcp__t3_code__html_render")!;
    const publicPreview = harness.tools.find((tool) => tool.name === "mcp__t3-code__html_preview")!;
    const aliasPreview = harness.tools.find((tool) => tool.name === "mcp__t3_code__html_preview")!;
    const snapshot = harness.tools.find((tool) => tool.name === "mcp__t3-code__preview_snapshot")!;

    assert.equal(publicRender.executionMode, "sequential");
    assert.equal(aliasRender.executionMode, "sequential");
    assert.isUndefined(publicPreview.executionMode);
    assert.isUndefined(aliasPreview.executionMode);
    assert.isUndefined(snapshot.executionMode);

    // [write, html_preview(dark), html_preview(light)]: both wait for write, then run concurrently.
    harness.emitMessageEnd([
      { id: "write-html", name: "write" },
      { id: "prev-dark", name: "mcp__t3-code__html_preview" },
      { id: "prev-light", name: "mcp__t3_code__html_preview" },
    ]);

    const darkCall = publicPreview.execute("prev-dark", { path: "a.html", theme: "dark" });
    const lightCall = aliasPreview.execute("prev-light", { path: "a.html", theme: "light" });

    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(events, []);

    events.push("write-done");
    const bothStartedAfterWrite = waitForInFlightPreviews(2);
    await harness.emitToolResult(
      {
        toolCallId: "write-html",
        toolName: "write",
        input: { path: "a.html" },
        content: [{ type: "text", text: "wrote" }],
        isError: false,
      },
      { cwd: "/tmp" },
    );

    await bothStartedAfterWrite;
    assert.equal(maxConcurrentPreviews, 2);
    assert.deepEqual(events, ["write-done", "preview-start:dark", "preview-start:light"]);

    for (const finish of activePreviews.splice(0)) finish();
    await Promise.all([darkCall, lightCall]);

    // Sibling previews with no preceding writer run immediately without waiting.
    harness.emitMessageEnd([
      { id: "prev-free-1", name: "mcp__t3-code__html_preview" },
      { id: "prev-free-2", name: "mcp__t3-code__html_preview" },
    ]);
    const bothFreeStarted = waitForInFlightPreviews(2);
    const free1 = publicPreview.execute("prev-free-1", { path: "a.html", theme: "dark" });
    const free2 = publicPreview.execute("prev-free-2", { path: "a.html", theme: "light" });
    await bothFreeStarted;
    assert.equal(activePreviews.length, 2);
    for (const finish of activePreviews.splice(0)) finish();
    await Promise.all([free1, free2]);

    // html_render fallback also waits for earlier writers if Pi lacks executionMode.
    harness.emitMessageEnd([
      { id: "bash-gen", name: "bash" },
      { id: "render-1", name: "mcp__t3-code__html_render" },
    ]);
    const renderCall = publicRender.execute("render-1", { path: "a.html" });
    await Promise.resolve();
    await Promise.resolve();
    assert.notInclude(events, "call:html_render");
    harness.emitToolExecutionEnd("bash-gen");
    await renderCall;
    assert.include(events, "call:html_render");
  });

  it("aborts waiting html_preview and read retries cleanly and releases gates on turn/agent/session end", async () => {
    const harness = await loadParallelOrderHarness({ modern: true });
    const publicPreview = harness.tools.find((tool) => tool.name === "mcp__t3-code__html_preview")!;

    harness.emitMessageEnd([
      { id: "bash-slow", name: "bash" },
      { id: "prev-abort", name: "mcp__t3-code__html_preview" },
      { id: "read-abort", name: "read" },
    ]);

    const controller = new AbortController();
    const previewPromise = publicPreview.execute(
      "prev-abort",
      { path: "a.html" },
      controller.signal,
    );
    const readPromise = harness.emitToolResult(
      {
        toolCallId: "read-abort",
        toolName: "read",
        input: { path: "a.txt" },
        content: [{ type: "text", text: "ENOENT: no such file or directory" }],
        isError: true,
      },
      { cwd: "/tmp", signal: controller.signal },
    );

    controller.abort(new Error("user cancelled"));
    let previewRejected = false;
    try {
      await previewPromise;
    } catch {
      previewRejected = true;
    }
    assert.isTrue(previewRejected);
    assert.equal(harness.mcpCalls.length, 0);
    assert.isUndefined(await readPromise);

    // session_shutdown releases waiting gates as aborted without firing stale calls.
    harness.emitMessageEnd([
      { id: "bash-stuck", name: "bash" },
      { id: "prev-shutdown", name: "mcp__t3-code__html_preview" },
      { id: "read-shutdown", name: "read" },
    ]);
    const shutdownPreview = publicPreview.execute("prev-shutdown", { path: "b.html" });
    const shutdownRead = harness.emitToolResult(
      {
        toolCallId: "read-shutdown",
        toolName: "read",
        input: { path: "b.txt" },
        content: [{ type: "text", text: "ENOENT: no such file or directory" }],
        isError: true,
      },
      { cwd: "/tmp" },
    );
    await Promise.resolve();
    harness.handlers.get("session_shutdown")!({ reason: "exit" }, {});
    let shutdownRejected = false;
    try {
      await shutdownPreview;
    } catch {
      shutdownRejected = true;
    }
    assert.isTrue(shutdownRejected);
    assert.equal(harness.mcpCalls.length, 0);
    assert.isUndefined(await shutdownRead);
  });
});
