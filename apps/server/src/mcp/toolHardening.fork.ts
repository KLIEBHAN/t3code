import * as Predicate from "effect/Predicate";
import * as McpSchema from "effect/ai/McpSchema";

interface PropertyHardening {
  readonly path: ReadonlyArray<string>;
  readonly suffix: string;
}

interface ToolHardeningSpec {
  readonly descriptionSuffix?: string;
  readonly properties?: ReadonlyArray<PropertyHardening>;
}

/**
 * Fork-owned MCP tool copy hardening applied at registration time so upstream
 * toolkit definitions and `agentContextBudget.json` stay untouched across daily syncs.
 */
export const FORK_TOOL_HARDENING: Readonly<Record<string, ToolHardeningSpec>> = {
  orchestrator_capabilities: {
    descriptionSuffix: 'Omit `environmentId` for this machine (never `""` or `"local"`).',
  },
  delegate_task: {
    descriptionSuffix:
      "For a local task in this thread's project, omit `target.projectId` and linked-host targets. For another local project on this machine, use `t3_project_list` and `t3_thread_launch` with `projectId`.",
    properties: [
      {
        path: ["target", "environmentId"],
        suffix:
          'Linked remote environment ID from `t3_environment_links` only; omit for local tasks (never `""` or `"local"`).',
      },
      {
        path: ["target", "projectId"],
        suffix:
          "Remote tasks only (with `target.environmentId`); omit for this thread's project, and use `t3_thread_launch` for another local project.",
      },
      {
        path: ["target", "options"],
        suffix: 'Prefer a JSON object (e.g. `{"thinking":"high"}`), never a string array.',
      },
    ],
  },
  list_scheduled_tasks: {
    descriptionSuffix:
      'Omit unused optional keys (`environmentId`, `projectId`, `scheduledTaskId`); never pass `""` or `"local"`.',
  },
  html_preview: {
    descriptionSuffix:
      'Pass either `path` or `html`, never both (omit the unused key). Check both `appearance:"dark"` and `"light"` at 728 px, and keep `path` on disk until after `html_render` completes.',
  },
  html_render: {
    descriptionSuffix:
      "Pass either `path` or `html`, never both, and set `height` to the exact `contentHeight` from `html_preview`.",
  },
  device_close: {
    descriptionSuffix: "Call when done; omit `shutdown: true` on shared simulators.",
  },
  pull_request_create: {
    descriptionSuffix:
      "On plain SSH mirrors without a forge API or forks targeting another remote or host than the detected forge, use the forge CLI and `link_pull_request`.",
  },
  pull_request_read: {
    descriptionSuffix:
      'Omit unused optional keys (never `""`). Use the forge CLI if the repo\'s target fork differs from the detected forge.',
    properties: [
      {
        path: ["repository"],
        suffix: "Repository as `owner/repo` without host or URL.",
      },
    ],
  },
};

const HTML_SOURCE_TOOLS: ReadonlySet<string> = new Set(["html_preview", "html_render"]);

function appendSuffix(existing: string | undefined, suffix: string): string {
  if (existing === undefined || existing.length === 0) return suffix;
  if (existing === suffix || existing.endsWith(` ${suffix}`)) return existing;
  return `${existing} ${suffix}`;
}

function removeSuffix(existing: string | undefined, suffix: string): string | undefined {
  if (existing === undefined) return undefined;
  if (existing === suffix) return undefined;
  const appended = ` ${suffix}`;
  return existing.endsWith(appended) ? existing.slice(0, -appended.length) : existing;
}

function mapSchemaProperty(
  schema: unknown,
  path: ReadonlyArray<string>,
  transform: (node: Record<string, unknown>) => Record<string, unknown>,
): unknown {
  if (path.length === 0 || !Predicate.isObject(schema)) return schema;
  const record = schema as Record<string, unknown>;
  const properties = record.properties;
  if (!Predicate.isObject(properties)) return schema;
  const propsRecord = properties as Record<string, unknown>;
  const [head, ...rest] = path;
  if (head === undefined || !(head in propsRecord)) return schema;
  const target = propsRecord[head];
  if (!Predicate.isObject(target)) return schema;
  const nextTarget =
    rest.length === 0
      ? transform(target as Record<string, unknown>)
      : mapSchemaProperty(target, rest, transform);
  if (nextTarget === target) return schema;
  return {
    ...record,
    properties: {
      ...propsRecord,
      [head]: nextTarget,
    },
  };
}

function applyPropertySuffix(schema: unknown, property: PropertyHardening): unknown {
  return mapSchemaProperty(schema, property.path, (node) => {
    const current = typeof node.description === "string" ? node.description : undefined;
    const next = appendSuffix(current, property.suffix);
    return next === current ? node : { ...node, description: next };
  });
}

function stripPropertySuffix(schema: unknown, property: PropertyHardening): unknown {
  return mapSchemaProperty(schema, property.path, (node) => {
    if (typeof node.description !== "string") return node;
    const next = removeSuffix(node.description, property.suffix);
    if (next === node.description) return node;
    if (next === undefined) {
      const { description: _removed, ...rest } = node;
      return rest;
    }
    return { ...node, description: next };
  });
}

export function applyForkToolHardening(tool: McpSchema.Tool): McpSchema.Tool {
  const spec = FORK_TOOL_HARDENING[tool.name];
  if (spec === undefined) return tool;
  const description =
    spec.descriptionSuffix === undefined
      ? tool.description
      : appendSuffix(tool.description, spec.descriptionSuffix);
  let inputSchema: unknown = tool.inputSchema;
  for (const property of spec.properties ?? []) {
    inputSchema = applyPropertySuffix(inputSchema, property);
  }
  if (description === tool.description && inputSchema === tool.inputSchema) {
    return tool;
  }
  return new McpSchema.Tool({
    ...tool,
    ...(description === undefined ? {} : { description }),
    inputSchema: inputSchema as McpSchema.Tool["inputSchema"],
  });
}

/** Reverses `applyForkToolHardening` so `AgentContextBudget.test.ts` measures upstream schemas. */
export function stripForkToolHardening<
  T extends {
    readonly name: string;
    readonly description?: string | undefined;
    readonly inputSchema?: unknown;
  },
>(tool: T): T {
  const spec = FORK_TOOL_HARDENING[tool.name];
  if (spec === undefined) return tool;
  const description =
    spec.descriptionSuffix === undefined
      ? tool.description
      : removeSuffix(tool.description, spec.descriptionSuffix);
  let inputSchema = tool.inputSchema;
  for (const property of spec.properties ?? []) {
    inputSchema = stripPropertySuffix(inputSchema, property);
  }
  if (description === tool.description && inputSchema === tool.inputSchema) {
    return tool;
  }
  return {
    ...tool,
    description,
    inputSchema,
  };
}

/**
 * Extends upstream's blank-`html` workaround in `html/handlers.ts` to run before schema
 * `isMinLength(1)` validation and to cover symmetric blank `path` alongside non-empty `html`.
 */
export function normalizeForkToolArguments<T>(toolName: string, payload: T): T {
  if (!HTML_SOURCE_TOOLS.has(toolName) || !Predicate.isObject(payload) || Array.isArray(payload)) {
    return payload;
  }
  const record = payload as Record<string, unknown>;
  const hasNonEmptyPath = typeof record.path === "string" && record.path.trim().length > 0;
  const hasNonEmptyHtml = typeof record.html === "string" && record.html.trim().length > 0;
  if (hasNonEmptyPath && typeof record.html === "string" && record.html.trim().length === 0) {
    const { html: _blankHtml, ...rest } = record;
    return rest as T;
  }
  if (hasNonEmptyHtml && typeof record.path === "string" && record.path.trim().length === 0) {
    const { path: _blankPath, ...rest } = record;
    return rest as T;
  }
  return payload;
}
