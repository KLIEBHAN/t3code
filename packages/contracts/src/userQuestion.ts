import * as Schema from "effect/Schema";

import { RuntimeRequestId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { OrchestratorMcpClientRequestId } from "./orchestratorMcp.ts";

const AskUserOption = Schema.Struct({
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  description: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
});

const AskUserQuestion = Schema.Struct({
  header: TrimmedNonEmptyString.check(Schema.isMaxLength(80)).annotate({
    description: "Topic in a few words.",
  }),
  question: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)).annotate({
    description:
      "Markdown. The user may read it in a list, away from this thread, so say what it is about and what each choice leads to.",
  }),
  options: Schema.optional(
    Schema.Array(AskUserOption).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(9),
      // An answer names its option by label.
      Schema.makeFilter(
        (options) => new Set(options.map(({ label }) => label)).size === options.length,
        { expected: "options with different labels" },
      ),
    ),
  ).annotate({ description: "Recommended one first. The user can always write an answer." }),
  multiSelect: Schema.optional(Schema.Boolean),
});

export const AskUserInput = Schema.Struct({
  questions: Schema.Array(AskUserQuestion).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId).annotate({
    description: "Retry key.",
  }),
});
export type AskUserInput = typeof AskUserInput.Type;

export const AskUserResult = Schema.Struct({
  requestId: RuntimeRequestId,
  message: Schema.String,
});
export type AskUserResult = typeof AskUserResult.Type;
