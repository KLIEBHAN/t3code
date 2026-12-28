/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import {
  deviceUpdateRows,
  forkUpdateActionState,
  runningThreadsOnEnvironment,
  updateReportUnavailable,
} from "@t3tools/client-runtime/state/needs-you";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthDiagnosticsReadScope, AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import type { ForkDeviceUpdateAction, ServerConfig } from "@t3tools/contracts/server";
import {
  DownloadIcon,
  MonitorIcon,
  RefreshCwIcon,
  RotateCwIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useNowMinute } from "../../hooks/useNowMinute";
import { readThreadShells, useServerConfigs } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

export function InboxUpdates() {
  const configs = useServerConfigs();
  if (!configs.size)
    return (
      <p className="text-sm text-muted-foreground">
        Connect to an environment to see its installed builds.
      </p>
    );
  return [...configs].map(([key, config]) => <HostUpdates key={key} config={config} />);
}

function HostUpdates({
  config,
}: {
  config: Pick<ServerConfig, "forkDeviceUpdates" | "forkDeviceUpdateControls" | "environment">;
}) {
  const { environmentId, label } = config.environment;
  const { connection } = useEnvironmentConnection(environmentId);
  const permitted = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const canMaintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const unavailable = updateReportUnavailable(connection?.phase === "connected", config, permitted);
  const { data, error, isPending, isSuccess, refresh } = useEnvironmentQuery(
    unavailable ? null : serverEnvironment.forkDeviceUpdates({ environmentId, input: {} }),
  );
  const runUpdate = useAtomCommand(serverEnvironment.runForkDeviceUpdate);
  const [submitting, setSubmitting] = useState<ForkDeviceUpdateAction | null>(null);
  const nowMs = Date.parse(`${useNowMinute()}Z`);
  const actions = forkUpdateActionState(
    data,
    canMaintain,
    config.forkDeviceUpdateControls === true,
  );
  const activeAction = actions.activeAction;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- poll the host report while a detached updater run is active
  useEffect(() => {
    if (unavailable || activeAction === null) return;
    const id = setInterval(() => {
      refresh();
    }, 3_000);
    return () => clearInterval(id);
  }, [activeAction, refresh, unavailable]);

  const trigger = async (action: ForkDeviceUpdateAction) => {
    if (submitting !== null) return;
    if (action === "install_mac") {
      const running = runningThreadsOnEnvironment(readThreadShells(), environmentId);
      const warning =
        running > 0
          ? `${running === 1 ? "1 thread is" : `${running} threads are`} currently running in ${label}. Restarting interrupts them and any other loaded profiles on this Mac until T3 Code (Fork) starts again.`
          : `No threads are running in ${label}. Restarting replaces the app bundle and also restarts any other loaded profiles on this Mac.`;
      const confirmed = await requestConfirmDialog(
        `Restart ${label} to install the staged update?\n${warning}`,
        { variant: running > 0 ? "destructive" : "default" },
      );
      if (!confirmed) return;
    }
    setSubmitting(action);
    const result = await runUpdate({ environmentId, input: { action } });
    setSubmitting(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: `Could not start update on ${label}`,
        description: failure instanceof Error ? failure.message : String(failure),
      });
      return;
    }
    toastManager.add({
      type: result.value.started ? "info" : "warning",
      title: label,
      description: result.value.message,
    });
    refresh();
  };

  return (
    <section aria-label={label} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium">{label}</h3>
        {data && (
          <time className="text-xs text-muted-foreground" dateTime={data.reportedAt}>
            Last report ·{" "}
            {new Date(data.reportedAt).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </time>
        )}
        {!unavailable && actions.canCheck && (
          <Button
            size="sm"
            variant="outline"
            disabled={submitting !== null}
            onClick={() => void trigger("check")}
          >
            <DownloadIcon />
            {submitting === "check" ? "Starting…" : "Check updates"}
          </Button>
        )}
        {!unavailable && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Refresh updates for ${label}`}
            disabled={isPending}
            onClick={refresh}
          >
            <RefreshCwIcon />
          </Button>
        )}
      </div>
      {actions.activeDetail ? (
        <p role="status" className="text-xs text-muted-foreground">
          {actions.activeDetail}
        </p>
      ) : actions.lastResult ? (
        <p
          role="status"
          className={
            actions.lastResult.status === "failed"
              ? "text-xs text-destructive"
              : "text-xs text-muted-foreground"
          }
        >
          {actions.lastResult.summary} ·{" "}
          {new Date(actions.lastResult.finishedAt).toLocaleTimeString(undefined, {
            timeStyle: "short",
          })}
        </p>
      ) : null}
      {!data ? (
        <p role="status" className="text-sm text-muted-foreground">
          {unavailable ??
            (error
              ? "Couldn’t load the report. Try refreshing."
              : isSuccess
                ? "The updater hasn’t reported yet."
                : "Loading updates…")}
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {deviceUpdateRows(data, nowMs).map((row) => (
            <article
              key={row.device}
              className="flex flex-col space-y-3 rounded-xl border border-border bg-card p-4 text-sm"
            >
              <h4 className="flex flex-wrap items-center gap-2 font-semibold">
                {row.device === "Mac" ? (
                  <MonitorIcon className="size-4" />
                ) : (
                  <SmartphoneIcon className="size-4" />
                )}
                {row.device}
                {row.staged && <Badge variant="info">Ready to install</Badge>}
                {row.profileExpiry && row.profileExpiry.tone !== "normal" && (
                  <Badge variant={row.profileExpiry.tone === "expired" ? "error" : "warning"}>
                    {row.profileExpiry.label}
                  </Badge>
                )}
              </h4>
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">Installed</div>
                <div className="select-text font-mono text-xs wrap-anywhere">{row.installed}</div>
                {row.included && (
                  <p className="select-text text-xs text-muted-foreground">
                    Included PRs · {row.included}
                  </p>
                )}
                {row.profileExpiry && (
                  <p className="text-xs text-muted-foreground">
                    {row.profileExpiry.label} ·{" "}
                    {new Date(row.profileExpiry.expiresAt).toLocaleString(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </p>
                )}
              </div>
              <div className="space-y-2 border-t pt-3">
                {row.staged ? (
                  <>
                    <div className="text-xs text-muted-foreground">Update</div>
                    <div className="select-text font-mono text-xs wrap-anywhere">{row.staged}</div>
                    {row.available && (
                      <p className="select-text text-xs text-muted-foreground">
                        New PRs · {row.available}
                      </p>
                    )}
                    {row.stagedRenewsProfile && row.stagedProfileExpiry && (
                      <p className="text-xs text-muted-foreground">
                        Renews profile until{" "}
                        {new Date(row.stagedProfileExpiry.expiresAt).toLocaleString(undefined, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">No update staged</p>
                )}
                {row.device === "Mac" && actions.canInstallMac && (
                  <div>
                    <Button
                      size="sm"
                      variant="default"
                      disabled={submitting !== null}
                      onClick={() => void trigger("install_mac")}
                    >
                      <RotateCwIcon />
                      {submitting === "install_mac" ? "Restarting…" : "Restart & install"}
                    </Button>
                  </div>
                )}
                {row.device === "iPhone" && actions.canInstallIphone && (
                  <div>
                    <Button
                      size="sm"
                      variant={row.staged ? "default" : "outline"}
                      disabled={submitting !== null}
                      onClick={() => void trigger("install_iphone")}
                    >
                      <SmartphoneIcon />
                      {submitting === "install_iphone"
                        ? "Starting…"
                        : row.staged
                          ? "Install on iPhone"
                          : "Update iPhone"}
                    </Button>
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
