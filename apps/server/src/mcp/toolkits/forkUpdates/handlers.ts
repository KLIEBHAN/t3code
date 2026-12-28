import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ForkDeviceUpdates from "../../../forkDeviceUpdates.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ForkUpdatesToolkit } from "./tools.ts";

const verifyEnvironmentScope = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== scope.environmentId) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  }
  return scope;
});

export const layer = McpToolAccess.toLayer(ForkUpdatesToolkit, {
  t3_fork_device_updates_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      yield* verifyEnvironmentScope;
      const updates = yield* ForkDeviceUpdates.ForkDeviceUpdates;
      return { report: yield* updates.read };
    }),
  ),
  t3_fork_device_update_run: McpToolAccess.writesEnvironment(({ action }, check) =>
    Effect.gen(function* () {
      const scope = yield* verifyEnvironmentScope;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const updates = yield* ForkDeviceUpdates.ForkDeviceUpdates;
      const runAction = Effect.gen(function* () {
        yield* check;
        return yield* updates.run({ action }).pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code:
                  error.reason === "unsupported" || error.reason === "unavailable"
                    ? "capability_denied"
                    : "orchestration_error",
                message: error.message,
              }),
          ),
        );
      });
      return yield* scope.thread === undefined
        ? runAction
        : executor.withLock(scope.thread.threadId, runAction);
    }),
  ),
});
