import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import {
  ForkDeviceUpdateAction,
  ForkDeviceUpdateRunResult,
  ForkDeviceUpdates,
} from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ForkDeviceUpdatesService from "../../../forkDeviceUpdates.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    ThreadCommandExecutor.ThreadCommandExecutor,
    ForkDeviceUpdatesService.ForkDeviceUpdates,
  ],
};

const ForkDeviceUpdatesReadTool = Tool.make("t3_fork_device_updates_read", {
  ...shared,
  description:
    "Read the latest T3 Code fork device update report for a macOS environment and its paired iPhone, including installed and staged builds, iPhone profile expiry, and active or last update action status.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
  }),
  success: Schema.Struct({
    report: Schema.NullOr(ForkDeviceUpdates),
  }),
})
  .annotate(Tool.Title, "Read fork device updates")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ForkDeviceUpdateRunTool = Tool.make("t3_fork_device_update_run", {
  ...shared,
  description:
    "Trigger an allowlisted T3 Code fork update action on a macOS environment: check for updates (`check`), restart to install a staged Mac build (`install_mac`), or build/install wirelessly onto the paired iPhone (`install_iphone`). Live full-access or default caller only.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: ForkDeviceUpdateAction,
  }),
  success: ForkDeviceUpdateRunResult,
})
  .annotate(Tool.Title, "Run fork device update")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const ForkUpdatesToolkit = Toolkit.make(ForkDeviceUpdatesReadTool, ForkDeviceUpdateRunTool);
