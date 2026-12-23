import { AskUserInput, AskUserResult, OrchestratorMcpFailure } from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as UserQuestions from "../../../orchestration-v2/UserQuestions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// It only adds a card to the caller's own thread, so read-only sandboxes and plan mode may use it.
const AskUserTool = Tool.make("t3_ask_user", {
  description:
    "Leave the user a question without waiting. It notifies them and joins the list of questions from all their threads, where they can answer. Use it for each decision you need from the user when you are about to end your turn, instead of asking only in the reply. Finish your turn after it: the answer arrives as a message in this thread. Don't use it for what you can decide yourself, or for secrets (`request_secret`).",
  parameters: AskUserInput,
  success: AskUserResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    UserQuestions.UserQuestions,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Leave the user a question")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const AskUserToolkit = Toolkit.make(AskUserTool);
