import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ForkPhonePushTestResult } from "@t3tools/contracts/server";
import { ForkPhonePushEvents, ForkPhonePushSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ResolvedForkPhonePushSchema = Schema.Struct({
  enabled: Schema.Boolean,
  events: ForkPhonePushEvents,
  skipWhenActive: Schema.Boolean,
  quietHoursEnabled: Schema.Boolean,
  quietStartHour: Schema.Int,
  quietEndHour: Schema.Int,
  allowUrgentDuringQuiet: Schema.Boolean,
  mutedProjectIds: Schema.Array(ProjectId),
});

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    Settings.ServerSettingsService,
    ThreadCommandExecutor.ThreadCommandExecutor,
    FileSystem.FileSystem,
    Path.Path,
    HostProcess.Environment,
    HostProcess.HomeDirectory,
    HostProcess.Hostname,
    ChildProcessSpawner.ChildProcessSpawner,
  ],
};

const ForkPhonePushReadTool = Tool.make("t3_fork_phone_push_read", {
  ...shared,
  description:
    "Read the resolved server-side Bark/ntfy phone push settings for an environment (enabled state, event filter, quiet hours, and muted project IDs).",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
  }),
  success: ResolvedForkPhonePushSchema,
})
  .annotate(Tool.Title, "Read fork phone push settings")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ForkPhonePushUpdateTool = Tool.make("t3_fork_phone_push_update", {
  ...shared,
  description:
    "Update server-side Bark/ntfy phone push settings for an environment. Omitted fields keep their current value. Live full-access or default caller only.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...ForkPhonePushSettings.fields,
  }),
  success: ResolvedForkPhonePushSchema,
})
  .annotate(Tool.Title, "Update fork phone push settings")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ForkPhonePushTestTool = Tool.make("t3_fork_phone_push_test", {
  ...shared,
  description:
    "Send a test Bark/ntfy phone push notification from an environment using its configured local sender scripts. Live full-access or default caller only.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
  }),
  success: ForkPhonePushTestResult,
})
  .annotate(Tool.Title, "Send test fork phone push")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const ForkPhonePushToolkit = Toolkit.make(
  ForkPhonePushReadTool,
  ForkPhonePushUpdateTool,
  ForkPhonePushTestTool,
);
