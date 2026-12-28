/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import {
  deviceUpdateRows,
  deviceUpdateStatusBadge,
  forkUpdateActionState,
  profileExpiryRemainingRatio,
  runningThreadsOnEnvironment,
  updateReportUnavailable,
} from "@t3tools/client-runtime/state/needs-you";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthDiagnosticsReadScope, AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import { cn } from "../../lib/utils";
import { readThreadShells, useServerConfigs } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { ScrollArea } from "../ui/scroll-area";
import { toastManager } from "../ui/toast";

type UpdateConfig = Pick<
  ServerConfig,
  "forkDeviceUpdates" | "forkDeviceUpdateControls" | "environment"
>;

interface SelectedDevice {
  readonly environmentId: EnvironmentId;
  readonly device: "Mac" | "iPhone";
}

function dotToneClass(tone: "info" | "error" | "warning" | "success" | "neutral") {
  if (tone === "info") return "bg-info";
  if (tone === "error") return "bg-destructive";
  if (tone === "warning") return "bg-warning";
  if (tone === "success") return "bg-success";
  return "bg-muted-foreground/45";
}

function badgeVariant(tone: "info" | "error" | "warning" | "success" | "neutral") {
  return tone === "neutral" ? "secondary" : tone;
}

export function InboxUpdates() {
  const configs = useServerConfigs();
  const [selected, setSelected] = useState<SelectedDevice | null>(null);
  const entries = [...configs.entries()];
  const firstEntry = entries[0];

  if (!firstEntry) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MonitorIcon />
            </EmptyMedia>
            <EmptyTitle>No environments connected</EmptyTitle>
            <EmptyDescription>
              Connect to a Mac environment to see its installed and staged builds.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const activeSelection: SelectedDevice =
    selected && configs.has(selected.environmentId)
      ? selected
      : { environmentId: firstEntry[0], device: "Mac" };
  const activeConfig = configs.get(activeSelection.environmentId) ?? firstEntry[1];
  const multiHost = entries.length > 1;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[248px_minmax(0,1fr)] lg:grid-cols-[272px_minmax(0,1fr)]">
      <aside
        aria-label="Devices"
        className="flex min-h-0 flex-col border-b border-border bg-muted/25 md:border-e md:border-b-0 max-md:max-h-44"
      >
        <ScrollArea className="min-h-0 flex-1" scrollFade>
          <div className="flex flex-col gap-1 p-2.5">
            <div className="flex items-center justify-between px-2 py-1 text-xs font-semibold text-muted-foreground">
              <span>Devices</span>
            </div>
            {entries.map(([envId, config]) => (
              <HostDeviceRailItems
                key={envId}
                config={config}
                multiHost={multiHost}
                selected={activeSelection}
                onSelect={setSelected}
              />
            ))}
          </div>
        </ScrollArea>
      </aside>
      <HostDeviceDetail
        key={activeSelection.environmentId}
        config={activeConfig}
        device={activeSelection.device}
        multiHost={multiHost}
      />
    </div>
  );
}

function HostDeviceRailItems({
  config,
  multiHost,
  selected,
  onSelect,
}: {
  config: UpdateConfig;
  multiHost: boolean;
  selected: SelectedDevice;
  onSelect: (next: SelectedDevice) => void;
}) {
  const { environmentId, label } = config.environment;
  const { connection } = useEnvironmentConnection(environmentId);
  const permitted = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const unavailable = updateReportUnavailable(connection?.phase === "connected", config, permitted);
  const { data, error, isSuccess } = useEnvironmentQuery(
    unavailable ? null : serverEnvironment.forkDeviceUpdates({ environmentId, input: {} }),
  );
  const nowMs = Date.parse(`${useNowMinute()}Z`);

  if (!data) {
    const isSelected = selected.environmentId === environmentId && selected.device === "Mac";
    const statusText = unavailable
      ? "Unavailable"
      : error
        ? "Report error"
        : isSuccess
          ? "No report yet"
          : "Loading…";
    return (
      <button
        type="button"
        aria-current={isSelected ? "true" : undefined}
        onClick={() => onSelect({ environmentId, device: "Mac" })}
        className={cn(
          "flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isSelected ? "bg-card shadow-xs ring-1 ring-inset ring-border" : "hover:bg-accent/60",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              dotToneClass(error ? "error" : "neutral"),
            )}
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium" dir={textDirection(label)}>
            {label}
          </span>
        </span>
        <span className="truncate ps-3.5 text-xs text-muted-foreground">{statusText}</span>
      </button>
    );
  }

  const rows = deviceUpdateRows(data, nowMs);
  return rows.map((row) => {
    const isSelected = selected.environmentId === environmentId && selected.device === row.device;
    const badge = deviceUpdateStatusBadge(row);
    const title = row.device === "Mac" ? label : multiHost ? `iPhone · ${label}` : "iPhone";
    const shortCommit =
      row.device === "Mac"
        ? data.mac.installed?.commit.slice(0, 7)
        : data.iphone?.installed?.commit.slice(0, 7);
    return (
      <button
        key={`${environmentId}:${row.device}`}
        type="button"
        aria-current={isSelected ? "true" : undefined}
        onClick={() => onSelect({ environmentId, device: row.device })}
        className={cn(
          "flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isSelected ? "bg-card shadow-xs ring-1 ring-inset ring-border" : "hover:bg-accent/60",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            className={cn("size-1.5 shrink-0 rounded-full", dotToneClass(badge.tone))}
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium" dir={textDirection(title)}>
            {title}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 ps-3.5 text-xs text-muted-foreground">
          <span className="truncate">{badge.label}</span>
          {shortCommit ? (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0 font-mono">{shortCommit}</span>
            </>
          ) : null}
        </span>
      </button>
    );
  });
}

function HostDeviceDetail({
  config,
  device,
  multiHost,
}: {
  config: UpdateConfig;
  device: "Mac" | "iPhone";
  multiHost: boolean;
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

  const rows = data ? deviceUpdateRows(data, nowMs) : [];
  const row = rows.find((entry) => entry.device === device) ?? rows[0] ?? null;
  const activeDevice = row?.device ?? "Mac";
  const badge = row ? deviceUpdateStatusBadge(row) : null;
  const headingTitle = activeDevice === "Mac" ? label : multiHost ? `iPhone · ${label}` : "iPhone";
  const ratio = row?.profileExpiry
    ? profileExpiryRemainingRatio(row.profileExpiry.expiresAt, nowMs)
    : null;

  return (
    <section aria-label={headingTitle} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          {activeDevice === "Mac" ? (
            <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <SmartphoneIcon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold" dir={textDirection(headingTitle)}>
              {headingTitle}
            </h3>
            {data ? (
              <time className="block text-xs text-muted-foreground" dateTime={data.reportedAt}>
                Last report ·{" "}
                {new Date(data.reportedAt).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </time>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {badge ? <Badge variant={badgeVariant(badge.tone)}>{badge.label}</Badge> : null}
          {!unavailable ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Refresh updates for ${label}`}
              disabled={isPending}
              onClick={refresh}
            >
              <RefreshCwIcon />
            </Button>
          ) : null}
        </div>
      </div>

      <ScrollArea key={activeDevice} className="min-h-0 flex-1" scrollFade>
        <div className="space-y-4 p-5">
          {actions.activeDetail ? (
            <div
              role="status"
              className="rounded-lg border border-info/30 bg-info/8 px-3 py-2 text-xs text-info-foreground"
            >
              {actions.activeDetail}
            </div>
          ) : actions.lastResult ? (
            <div
              role="status"
              className={cn(
                "rounded-lg border px-3 py-2 text-xs",
                actions.lastResult.status === "failed"
                  ? "border-destructive/30 bg-destructive/8 text-destructive-foreground"
                  : "border-border bg-muted/40 text-muted-foreground",
              )}
            >
              {actions.lastResult.summary} ·{" "}
              {new Date(actions.lastResult.finishedAt).toLocaleTimeString(undefined, {
                timeStyle: "short",
              })}
            </div>
          ) : null}

          {!row ? (
            <p role="status" className="text-sm text-muted-foreground">
              {unavailable ??
                (error
                  ? "Couldn’t load the report. Try refreshing."
                  : isSuccess
                    ? "The updater hasn’t reported yet."
                    : "Loading updates…")}
            </p>
          ) : (
            <>
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-sm">
                  <span className="shrink-0 text-xs text-muted-foreground">Installed build</span>
                  <span className="select-text text-end font-mono text-xs wrap-anywhere">
                    {row.installed}
                  </span>
                </div>
                {row.included ? (
                  <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-sm">
                    <span className="shrink-0 text-xs text-muted-foreground">Included PRs</span>
                    <span className="select-text text-end text-xs wrap-anywhere">
                      {row.included}
                    </span>
                  </div>
                ) : null}
                {row.profileExpiry ? (
                  <div className="space-y-2 px-4 py-3 text-sm">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-xs text-muted-foreground">Signing profile</span>
                      <span className="flex items-center gap-1.5 text-xs">
                        {row.profileExpiry.tone !== "normal" ? (
                          <Badge
                            variant={row.profileExpiry.tone === "expired" ? "error" : "warning"}
                          >
                            {row.profileExpiry.label}
                          </Badge>
                        ) : (
                          <span>{row.profileExpiry.label}</span>
                        )}
                        <span aria-hidden className="text-muted-foreground">
                          ·
                        </span>
                        <span className="text-muted-foreground">
                          {new Date(row.profileExpiry.expiresAt).toLocaleString(undefined, {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                        </span>
                      </span>
                    </div>
                    {ratio !== null ? (
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn(
                            "h-full rounded-full",
                            row.profileExpiry.tone === "expired"
                              ? "bg-destructive"
                              : row.profileExpiry.tone === "warning"
                                ? "bg-warning"
                                : "bg-success",
                          )}
                          style={{ width: `${Math.round(ratio * 100)}%` }}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {row.staged ? (
                <div className="space-y-1.5 rounded-xl border border-info/30 bg-info/8 p-4 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-info-foreground">
                      Ready to install
                    </span>
                    <span className="select-text font-mono text-xs">{row.staged}</span>
                  </div>
                  {row.available ? (
                    <p className="select-text text-xs text-foreground">New PRs · {row.available}</p>
                  ) : null}
                  {row.stagedRenewsProfile && row.stagedProfileExpiry ? (
                    <p className="text-xs text-muted-foreground">
                      Renews profile until{" "}
                      {new Date(row.stagedProfileExpiry.expiresAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No update staged for this device.</p>
              )}
            </>
          )}
        </div>
      </ScrollArea>

      {!unavailable &&
      (actions.canCheck ||
        (activeDevice === "Mac" && actions.canInstallMac) ||
        (activeDevice === "iPhone" && actions.canInstallIphone)) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3">
          <div>
            {actions.canCheck ? (
              <Button
                size="sm"
                variant="outline"
                disabled={submitting !== null}
                onClick={() => void trigger("check")}
              >
                <DownloadIcon />
                {submitting === "check" ? "Starting…" : "Check updates"}
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {activeDevice === "Mac" && actions.canInstallMac ? (
              <Button
                size="sm"
                variant="default"
                disabled={submitting !== null}
                onClick={() => void trigger("install_mac")}
              >
                <RotateCwIcon />
                {submitting === "install_mac" ? "Restarting…" : "Restart & install"}
              </Button>
            ) : null}
            {activeDevice === "iPhone" && actions.canInstallIphone ? (
              <Button
                size="sm"
                variant={row?.staged ? "default" : "outline"}
                disabled={submitting !== null}
                onClick={() => void trigger("install_iphone")}
              >
                <SmartphoneIcon />
                {submitting === "install_iphone"
                  ? "Starting…"
                  : row?.staged
                    ? "Install on iPhone"
                    : "Update iPhone"}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
