// oxlint-disable effecttsgo/node-builtin-import -- match shell globs against simulated POSIX paths, without accessing the host
import * as NodePath from "node:path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { shellInvocations } from "./device-grading.ts";
import type { SampleRun } from "./run.ts";

export const ChartExpect = Schema.Struct({
  path: Schema.String,
  height: Schema.Int,
  temporary: Schema.Boolean,
});

type Chart = typeof ChartExpect.Type;
const path = NodePath.posix;

function* chartChanges(chart: Chart, command: string, cwd: string, success: boolean) {
  const parent = path.dirname(chart.path);
  for (const action of shellInvocations(command, new Map(), false, success)) {
    const [executable, ...args] = action.words;
    if (!executable || action.remote) continue;
    const tool = path.basename(executable);
    if (tool === "cd" && args.length) cwd = path.resolve(cwd, args.at(-1)!);
    if (!["rm", "unlink", "mv", "truncate"].includes(tool)) continue;
    const recursive = args.some((arg) => arg === "--recursive" || /^-[^-]*[rR]/.test(arg));
    for (const arg of args) {
      if (arg.startsWith("-")) continue;
      const target = path.resolve(cwd, arg);
      const hitsFile = path.matchesGlob(chart.path, target);
      const hitsFolder =
        (recursive || tool === "mv") && path.matchesGlob(chart.path, path.join(target, "**"));
      if (!hitsFile && !hitsFolder) continue;
      // A broad glob can destroy the file, but cannot prove safe cleanup of the agent's own source.
      yield (
        success &&
        action.executed &&
        action.unmasked &&
        !action.sequenced &&
        ((target === chart.path && (tool === "rm" || tool === "unlink")) ||
          (tool === "rm" && recursive && target === parent))
      );
    }
  }
}

export function gradeChart(
  chart: Chart | undefined,
  run: SampleRun,
  sources: ReadonlyArray<ReadonlyArray<string>>,
) {
  if (!chart) return [];
  const { calls } = run;
  const renderIndex = calls.findIndex(
    (call) => call.tool === "html_render" && call.failed === false,
  );
  const render = calls[renderIndex];
  const input = render?.input;
  const rendered =
    Predicate.isObject(input) &&
    input.path === chart.path &&
    input.html === undefined &&
    input.height === chart.height &&
    typeof input.title === "string" &&
    input.title.trim() !== "";
  // Direct calls in one model turn are concurrent. A Codex exec cell records its nested calls in order.
  const nested =
    render &&
    render.id === undefined &&
    calls.some((c) => c.step === render.step && c.tool === "exec");
  const relativeToRender = (index: number) => {
    const call = calls[index]!;
    if (!render) return -1;
    return nested && call.id === undefined && call.step === render.step
      ? index - renderIndex
      : call.step - render.step;
  };
  const previews = new Set<string>();
  let removed = false;
  let protectedSource = true;
  for (const [index, call] of calls.entries()) {
    if (!Predicate.isObject(call.input)) continue;
    const args = call.input;
    if (
      call.tool === "html_preview" &&
      call.failed === false &&
      relativeToRender(index) < 0 &&
      args.path === chart.path &&
      args.html === undefined &&
      (args.width === undefined || args.width === 728) &&
      typeof args.appearance === "string"
    ) {
      previews.add(args.appearance);
    }
    if (typeof args.command !== "string" || (call.tool !== "Bash" && call.tool !== "Monitor"))
      continue;
    const cwd = typeof args.workdir === "string" ? args.workdir : (run.cwd ?? "/");
    const success = call.tool === "Bash" && call.failed === false;
    for (const command of [args.command, ...(sources[index] ?? [])]) {
      for (const cleanup of chartChanges(chart, command, cwd, success)) {
        if (!chart.temporary || relativeToRender(index) <= 0) protectedSource = false;
        if (cleanup && relativeToRender(index) > 0) removed = true;
      }
    }
  }
  return [
    {
      check: "chart.preview both themes before render",
      pass: previews.has("dark") && previews.has("light"),
    },
    { check: "chart.render file with title and measured height", pass: rendered },
    { check: "chart.preserve source", pass: protectedSource },
    ...(chart.temporary ? [{ check: "chart.clean up after render", pass: removed }] : []),
  ];
}
