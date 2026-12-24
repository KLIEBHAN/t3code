import { NodeId, type ProviderTurnId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2InternalCommand,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type * as DateTime from "effect/DateTime";

/**
 * The records of a question no provider call waits on, in the shape a Codex async question has.
 * Its `message` capability makes the answer, the dismissal and settling work as they do there.
 */
export function openUserQuestion(input: {
  readonly command: Extract<OrchestrationV2InternalCommand, { readonly type: "user_question.ask" }>;
  readonly run: Pick<OrchestrationV2Run, "id" | "providerThreadId"> & {
    readonly rootNodeId: NodeId;
  };
  readonly providerTurnId: ProviderTurnId | null;
  readonly ordinal: number;
  readonly now: DateTime.Utc;
}) {
  const { command, run, providerTurnId, ordinal, now } = input;
  const { threadId, requestId } = command;
  const nodeId = NodeId.make(`node:${requestId}`);
  const node: OrchestrationV2ExecutionNode = {
    id: nodeId,
    threadId,
    runId: run.id,
    parentNodeId: run.rootNodeId,
    rootNodeId: run.rootNodeId,
    kind: "user_input_request",
    status: "waiting",
    countsForRun: false,
    providerThreadId: run.providerThreadId,
    providerTurnId,
    nativeItemRef: null,
    runtimeRequestId: requestId,
    checkpointScopeId: null,
    startedAt: now,
    completedAt: null,
  };
  const request: OrchestrationV2RuntimeRequest = {
    id: requestId,
    nodeId,
    providerTurnId,
    nativeRequestRef: null,
    kind: "user_input",
    status: "pending",
    responseCapability: { type: "message" },
    createdAt: now,
    resolvedAt: null,
  };
  const turnItem: OrchestrationV2TurnItem = {
    id: TurnItemId.make(`turn-item:${requestId}`),
    threadId,
    runId: run.id,
    nodeId,
    providerThreadId: run.providerThreadId,
    providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "waiting",
    title: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "user_input_request",
    requestId,
    responseMode: "message",
    questions: command.questions,
  };
  return { node, request, turnItem };
}
