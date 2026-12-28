import {
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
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

  it("keeps triggering fork updates behind environment maintain scope on server and client", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverRunForkDeviceUpdate)).toBe(
      AuthEnvironmentMaintainScope,
    );
    expect(
      clientRpcRequiredScopes(WS_METHODS.serverRunForkDeviceUpdate, { action: "check" }),
    ).toEqual([AuthEnvironmentMaintainScope]);
  });

  it("keeps phone push test alerts behind settings write scope on server and client", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverTestForkPhonePush)).toBe(
      AuthSettingsWriteScope,
    );
    expect(clientRpcRequiredScopes(WS_METHODS.serverTestForkPhonePush, {})).toEqual([
      AuthSettingsWriteScope,
    ]);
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
