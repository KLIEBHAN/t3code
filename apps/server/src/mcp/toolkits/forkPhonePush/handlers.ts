import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { resolveForkPhonePushSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import { sendTestForkPhonePush } from "../../../forkPhonePush/sender.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ForkPhonePushToolkit } from "./tools.ts";

const unavailable = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: error.message,
  });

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

export const layer = McpToolAccess.toLayer(ForkPhonePushToolkit, {
  t3_fork_phone_push_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      yield* verifyEnvironmentScope;
      const settings = yield* Settings.ServerSettingsService;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return resolveForkPhonePushSettings(current);
    }),
  ),
  t3_fork_phone_push_update: McpToolAccess.writesEnvironment((patch, check) =>
    Effect.gen(function* () {
      const scope = yield* verifyEnvironmentScope;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const settings = yield* Settings.ServerSettingsService;
      const update = Effect.gen(function* () {
        yield* check;
        const current = resolveForkPhonePushSettings(
          yield* settings.getSettings.pipe(Effect.mapError(unavailable)),
        );
        const next = {
          enabled: patch.enabled ?? current.enabled,
          events: patch.events ?? current.events,
          skipWhenActive: patch.skipWhenActive ?? current.skipWhenActive,
          quietHoursEnabled: patch.quietHoursEnabled ?? current.quietHoursEnabled,
          quietStartHour: patch.quietStartHour ?? current.quietStartHour,
          quietEndHour: patch.quietEndHour ?? current.quietEndHour,
          allowUrgentDuringQuiet: patch.allowUrgentDuringQuiet ?? current.allowUrgentDuringQuiet,
          mutedProjectIds: patch.mutedProjectIds ?? current.mutedProjectIds,
        };
        const saved = yield* settings
          .updateSettings({ forkPhonePush: next })
          .pipe(Effect.mapError(unavailable));
        return resolveForkPhonePushSettings(saved);
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
  t3_fork_phone_push_test: McpToolAccess.writesEnvironment((_params, check) =>
    Effect.gen(function* () {
      const scope = yield* verifyEnvironmentScope;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const runTest = Effect.gen(function* () {
        yield* check;
        return yield* sendTestForkPhonePush();
      });
      return yield* scope.thread === undefined
        ? runTest
        : executor.withLock(scope.thread.threadId, runTest);
    }),
  ),
});
