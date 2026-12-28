import { AuthDiagnosticsReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { clientRpcRequiredScopes } from "@t3tools/contracts/clientRpcPermissions";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "vite-plus/test";

import { requiredScopeForRpcMethod } from "./RpcAuthorization.ts";

describe("RPC authorization scopes (fork)", () => {
  it("requires diagnostics access to read local fork update reports", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverForkDeviceUpdates)).toBe(
      AuthDiagnosticsReadScope,
    );
  });

  it("keeps draft completion, which spends model requests, behind operate scope on server and client", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverCompleteDraft)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(clientRpcRequiredScopes(WS_METHODS.serverCompleteDraft, { draft: "Run" })).toEqual([
      AuthOrchestrationOperateScope,
    ]);
  });
});
