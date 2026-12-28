/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { deviceUpdateRows, updateReportUnavailable } from "@t3tools/client-runtime/state/needs-you";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import type { ServerConfig } from "@t3tools/contracts/server";
import { MonitorIcon, RefreshCwIcon, SmartphoneIcon } from "lucide-react";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";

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
  config: Pick<ServerConfig, "forkDeviceUpdates" | "environment">;
}) {
  const { environmentId, label } = config.environment;
  const { connection } = useEnvironmentConnection(environmentId);
  const permitted = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const unavailable = updateReportUnavailable(connection?.phase === "connected", config, permitted);
  const { data, error, isPending, isSuccess, refresh } = useEnvironmentQuery(
    unavailable ? null : serverEnvironment.forkDeviceUpdates({ environmentId, input: {} }),
  );
  return (
    <section aria-label={label} className="space-y-3">
      <div className="flex items-center gap-2">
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
          {deviceUpdateRows(data).map((row) => (
            <article
              key={row.device}
              className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm"
            >
              <h4 className="flex items-center gap-2 font-semibold">
                {row.device === "Mac" ? (
                  <MonitorIcon className="size-4" />
                ) : (
                  <SmartphoneIcon className="size-4" />
                )}
                {row.device}
                {row.staged && <Badge variant="info">Ready to install</Badge>}
              </h4>
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">Installed</div>
                <div className="select-text font-mono text-xs wrap-anywhere">{row.installed}</div>
                {row.included && (
                  <p className="select-text text-xs text-muted-foreground">
                    Included PRs · {row.included}
                  </p>
                )}
              </div>
              <div className="space-y-1 border-t pt-3">
                {row.staged ? (
                  <>
                    <div className="text-xs text-muted-foreground">Update</div>
                    <div className="select-text font-mono text-xs wrap-anywhere">{row.staged}</div>
                    {row.available && (
                      <p className="select-text text-xs text-muted-foreground">
                        New PRs · {row.available}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">No update staged</p>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
