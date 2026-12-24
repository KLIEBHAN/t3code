import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as UserQuestions from "../../../orchestration-v2/UserQuestions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { AskUserToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(AskUserToolkit, {
  t3_ask_user: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        yield* McpInvocationContext.McpInvocationContext,
        "t3_ask_user",
      );
      const random = yield* SecureRandom.SecureRandom;
      const questions = yield* UserQuestions.UserQuestions;
      const requestId = yield* questions
        .ask({
          threadId: thread.threadId,
          providerInstanceId: thread.providerInstanceId,
          requestKey: input.clientRequestId ?? (yield* random.uuidV4()),
          questions: input.questions,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code:
                  error._tag === "UserQuestionNoActiveRunError"
                    ? "parent_not_active"
                    : "orchestration_error",
                message: error.message,
              }),
          ),
        );
      return {
        requestId,
        message:
          "The user sees the question. Finish your turn; the answer arrives as a message. Don't repeat the question in your reply.",
      };
    }),
  ),
});
