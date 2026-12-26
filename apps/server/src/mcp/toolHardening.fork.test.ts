import { expect, it } from "@effect/vitest";
import * as Predicate from "effect/Predicate";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";

import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import { AskUserToolkit } from "./toolkits/askUser/tools.ts";
import { DeviceStandardToolkit } from "./toolkits/device/tools.ts";
import { HtmlPreviewTool, HtmlRenderToolkit } from "./toolkits/html/tools.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import {
  applyForkToolHardening,
  FORK_TOOL_HARDENING,
  normalizeForkToolArguments,
  stripForkToolHardening,
} from "./toolHardening.fork.ts";

const makeMcpTool = (tool: Tool.Any) =>
  new McpSchema.Tool({
    name: tool.name,
    description: Tool.getDescription(tool),
    inputSchema: advertisedJsonSchema(tool),
  });

function propertyDescription(schema: unknown, path: ReadonlyArray<string>): string | undefined {
  let current: unknown = schema;
  for (const segment of path) {
    if (!Predicate.isObject(current)) return undefined;
    const properties = (current as Record<string, unknown>).properties;
    if (!Predicate.isObject(properties)) return undefined;
    current = (properties as Record<string, unknown>)[segment];
  }
  return Predicate.isObject(current) && typeof current.description === "string"
    ? current.description
    : undefined;
}

const HARDENED_UPSTREAM_TOOLS: ReadonlyArray<Tool.Any> = [
  OrchestratorToolkit.tools.orchestrator_capabilities,
  OrchestratorToolkit.tools.delegate_task,
  OrchestratorToolkit.tools.list_scheduled_tasks,
  HtmlPreviewTool,
  HtmlRenderToolkit.tools.html_render,
  DeviceStandardToolkit.tools.device_close,
  PullRequestsToolkit.tools.pull_request_create,
  PullRequestsToolkit.tools.pull_request_read,
];

it("hardens every configured upstream tool and round-trips byte-identically when stripped", () => {
  expect(HARDENED_UPSTREAM_TOOLS.map((tool) => tool.name).toSorted()).toEqual(
    Object.keys(FORK_TOOL_HARDENING).toSorted(),
  );

  for (const upstreamTool of HARDENED_UPSTREAM_TOOLS) {
    const raw = makeMcpTool(upstreamTool);
    const hardened = applyForkToolHardening(raw);
    const spec = FORK_TOOL_HARDENING[raw.name]!;

    expect(hardened.description).toContain(spec.descriptionSuffix);
    // Applying twice stays idempotent.
    expect(JSON.stringify(applyForkToolHardening(hardened))).toEqual(JSON.stringify(hardened));

    // Stripping recovers the exact upstream description and inputSchema for AgentContextBudget.
    const stripped = stripForkToolHardening({
      name: hardened.name,
      description: hardened.description,
      inputSchema: hardened.inputSchema,
    });
    expect(
      JSON.stringify({
        name: stripped.name,
        description: stripped.description,
        inputSchema: stripped.inputSchema,
      }),
    ).toEqual(
      JSON.stringify({
        name: raw.name,
        description: raw.description,
        inputSchema: raw.inputSchema,
      }),
    );
  }

  const delegate = applyForkToolHardening(makeMcpTool(OrchestratorToolkit.tools.delegate_task));
  expect(delegate.description).toContain(
    "use `t3_project_list` and `t3_thread_launch` with `projectId`",
  );
  expect(propertyDescription(delegate.inputSchema, ["target", "environmentId"])).toContain(
    "omit for local tasks",
  );
  expect(propertyDescription(delegate.inputSchema, ["target", "projectId"])).toContain(
    "use `t3_thread_launch` for another local project",
  );
  expect(propertyDescription(delegate.inputSchema, ["target", "options"])).toContain(
    "Prefer a JSON object",
  );

  const prRead = applyForkToolHardening(makeMcpTool(PullRequestsToolkit.tools.pull_request_read));
  expect(propertyDescription(prRead.inputSchema, ["repository"])).toContain("`owner/repo`");

  const askUserDescription = Tool.getDescription(AskUserToolkit.tools.t3_ask_user);
  expect(askUserDescription).toContain("Put options only here");
  expect(askUserDescription).toContain("keep the thread active");
});

it("drops a blank unused html or path argument on html tools while keeping real conflicts", () => {
  expect(normalizeForkToolArguments("html_preview", { path: "/tmp/chart.html", html: "" })).toEqual(
    { path: "/tmp/chart.html" },
  );
  expect(
    normalizeForkToolArguments("html_render", {
      path: "/tmp/chart.html",
      html: "   ",
      title: "T",
      height: 400,
    }),
  ).toEqual({ path: "/tmp/chart.html", title: "T", height: 400 });
  expect(
    normalizeForkToolArguments("html_preview", { html: "<html><body>ok</body></html>", path: "" }),
  ).toEqual({ html: "<html><body>ok</body></html>" });
  expect(
    normalizeForkToolArguments("html_preview", { path: "/tmp/chart.html", html: "<p>both</p>" }),
  ).toEqual({ path: "/tmp/chart.html", html: "<p>both</p>" });
  expect(normalizeForkToolArguments("html_preview", { path: "", html: "" })).toEqual({
    path: "",
    html: "",
  });
  expect(
    normalizeForkToolArguments("delegate_task", { task: "Check", html: "", path: "/tmp/x" }),
  ).toEqual({ task: "Check", html: "", path: "/tmp/x" });
});
