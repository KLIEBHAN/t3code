import { CommandId, RuntimeRequestId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AskUserInput } from "@t3tools/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "./ThreadManagementService.ts";

export class UserQuestionNoActiveRunError extends Schema.TaggedError<UserQuestionNoActiveRunError>()(
  "UserQuestionNoActiveRunError",
  {},
) {
  override get message(): string {
    return "Asking the user requires an active run owned by this MCP provider session.";
  }
}

export class UserQuestionRecordError extends Schema.TaggedError<UserQuestionRecordError>()(
  "UserQuestionRecordError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not show the question to the user.";
  }
}

/** Fork: questions an agent leaves for the user without waiting for the answer. */
export class UserQuestions extends Context.Service<
  UserQuestions,
  {
    readonly ask: (input: {
      readonly threadId: ThreadId;
      readonly providerInstanceId: ProviderInstanceId;
      /** The same key in the same run opens one question, however often it is sent. */
      readonly requestKey: string;
      readonly questions: AskUserInput["questions"];
    }) => Effect.Effect<RuntimeRequestId, UserQuestionNoActiveRunError | UserQuestionRecordError>;
  }
>()("t3/orchestration-v2/UserQuestions") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;

  const ask: UserQuestions["Service"]["ask"] = Effect.fn("UserQuestions.ask")(function* (input) {
    yield* Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId });
    const records = yield* threads
      .getThreadRecords(input.threadId, ["runs"])
      .pipe(Effect.mapError((cause) => new UserQuestionRecordError({ cause })));
    const run = ThreadManagementService.latestActiveRun(records);
    if (run === undefined || run.providerInstanceId !== input.providerInstanceId) {
      return yield* new UserQuestionNoActiveRunError();
    }
    const key = `${encodeURIComponent(run.id)}:${encodeURIComponent(input.requestKey)}`;
    const requestId = RuntimeRequestId.make(`user-question:${key}`);
    yield* threads
      .dispatch({
        type: "user_question.ask",
        commandId: CommandId.make(`command:user-question:${key}`),
        threadId: input.threadId,
        runId: run.id,
        requestId,
        questions: input.questions.map((question, index) => ({
          id: String(index),
          header: question.header,
          question: question.question,
          options: (question.options ?? []).map(({ label, description }) => ({
            label,
            // Clients leave out a description that repeats the label.
            description: description ?? label,
          })),
          ...(question.multiSelect === undefined ? {} : { multiSelect: question.multiSelect }),
        })),
      })
      .pipe(Effect.mapError((cause) => new UserQuestionRecordError({ cause })));
    return requestId;
  });

  return UserQuestions.of({ ask });
});

export const layer = Layer.effect(UserQuestions, make);
