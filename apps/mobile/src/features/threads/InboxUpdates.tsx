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
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { cn } from "../../lib/cn";
import { useNowMinuteMs } from "../../lib/clock";
import { appAtomRegistry } from "../../state/atom-registry";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

function statusDotClass(tone: "info" | "error" | "warning" | "success" | "neutral"): string {
  switch (tone) {
    case "info":
      return "bg-primary";
    case "error":
      return "bg-danger";
    case "warning":
      return "bg-warning-foreground";
    case "success":
      return "bg-emerald-500";
    case "neutral":
      return "bg-foreground-muted/45";
  }
}

function statusTextClass(tone: "info" | "error" | "warning" | "success" | "neutral"): string {
  switch (tone) {
    case "info":
      return "font-t3-medium text-primary-text";
    case "error":
      return "font-t3-medium text-danger-foreground";
    case "warning":
      return "font-t3-medium text-warning-foreground";
    case "success":
      return "font-t3-medium text-foreground-muted";
    case "neutral":
      return "text-foreground-muted";
  }
}

export function InboxUpdates() {
  const configs = useServerConfigs();
  return (
    <>
      {configs.size === 0 ? (
        <EmptyState
          variant="plain"
          title="No update reports"
          detail="Connect to an environment to see its installed builds."
        />
      ) : null}
      {[...configs].map(([environmentId, config]) => (
        <HostUpdates key={environmentId} environmentId={environmentId} config={config} />
      ))}
    </>
  );
}

function HostUpdates({
  environmentId,
  config,
}: {
  readonly environmentId: EnvironmentId;
  readonly config: ServerConfig;
}) {
  const { connection } = useEnvironmentConnection(environmentId);
  const permitted = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const canMaintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const unavailable = updateReportUnavailable(connection?.phase === "connected", config, permitted);
  const { data, error, isPending, isSuccess, refresh } = useEnvironmentQuery(
    unavailable ? null : serverEnvironment.forkDeviceUpdates({ environmentId, input: {} }),
  );
  const runUpdate = useAtomCommand(serverEnvironment.runForkDeviceUpdate, {
    label: "run fork device update",
    reportFailure: false,
  });
  const [submitting, setSubmitting] = useState<ForkDeviceUpdateAction | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const nowMs = useNowMinuteMs();
  const host = config.environment.label;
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

  const execute = async (action: ForkDeviceUpdateAction) => {
    if (submitting !== null) return;
    setSubmitting(action);
    setNotice(null);
    const result = await runUpdate({ environmentId, input: { action } });
    setSubmitting(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        `Could not start update on ${host}`,
        failure instanceof Error ? failure.message : String(failure),
      );
      return;
    }
    if (!result.value.started) {
      Dialog.alert(host, result.value.message);
      refresh();
      return;
    }
    setNotice(result.value.message);
    refresh();
  };

  const requestAction = (action: ForkDeviceUpdateAction) => {
    if (action !== "install_mac") {
      void execute(action);
      return;
    }
    const running = runningThreadsOnEnvironment(
      appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
      environmentId,
    );
    const message =
      running > 0
        ? `${running === 1 ? "1 thread is" : `${running} threads are`} currently running in ${host}. Restarting interrupts them and any other loaded profiles on this Mac until T3 Code (Fork) starts again.`
        : `No threads are running in ${host}. Restarting replaces the app bundle and also restarts any other loaded profiles on this Mac.`;
    Dialog.confirm({
      title: `Restart ${host}?`,
      message,
      confirmText: "Restart & install",
      destructive: running > 0,
      onConfirm: () => void execute("install_mac"),
    });
  };

  const reportTime =
    data &&
    new Date(data.reportedAt).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  const status =
    unavailable ??
    (error
      ? "Couldn’t load the report. Try refreshing."
      : isSuccess
        ? "The updater hasn’t reported yet."
        : "Loading updates…");

  return (
    <ListSection
      title={host}
      footer={reportTime ? `Last report · ${reportTime}` : ""}
      separated
      trailing={
        unavailable ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Refresh updates for ${host}`}
            disabled={isPending}
            onPress={refresh}
            className="size-[48px] items-center justify-center active:opacity-60 disabled:opacity-50"
          >
            <SymbolView name="arrow.clockwise" size={21} tintColorClassName="accent-foreground" />
          </Pressable>
        )
      }
    >
      {actions.activeDetail || actions.lastResult || notice ? (
        <View className="px-4 py-2.5">
          <Text
            textRole="footnote"
            accessibilityLiveRegion="polite"
            className={
              actions.activeDetail
                ? "text-primary-text"
                : actions.lastResult?.status === "failed"
                  ? "text-danger-foreground"
                  : "text-foreground-muted"
            }
          >
            {actions.activeDetail ??
              (actions.lastResult
                ? `${actions.lastResult.summary} · ${new Date(actions.lastResult.finishedAt).toLocaleTimeString(undefined, { timeStyle: "short" })}`
                : notice)}
          </Text>
        </View>
      ) : null}
      {data === null ? (
        <Text
          textRole="footnote"
          accessibilityLiveRegion="polite"
          className="p-4 text-foreground-muted"
        >
          {status}
        </Text>
      ) : (
        deviceUpdateRows(data, nowMs).map((row) => {
          const badge = deviceUpdateStatusBadge(row);
          const ratio = row.profileExpiry
            ? profileExpiryRemainingRatio(row.profileExpiry.expiresAt, nowMs)
            : null;
          return (
            <View key={row.device} className="gap-2 px-4 py-3.5">
              <View className="flex-row items-center justify-between gap-2">
                <View className="flex-row items-center gap-2">
                  <View
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    className={cn("size-2 rounded-full", statusDotClass(badge.tone))}
                  />
                  <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    <SymbolView
                      name={row.device === "Mac" ? "desktopcomputer" : "iphone"}
                      size={17}
                      tintColorClassName="accent-foreground"
                    />
                  </View>
                  <Text textRole="body" className="font-t3-medium">
                    {row.device}
                  </Text>
                </View>
                <Text textRole="footnote" className={statusTextClass(badge.tone)}>
                  {badge.label}
                </Text>
              </View>

              <View className="gap-0.5">
                <Text textRole="footnote" selectable>
                  {row.included ? `Installed · ${row.installed}` : row.installed}
                </Text>
                {row.included ? (
                  <Text textRole="footnote" className="text-foreground-muted" selectable>
                    PRs · {row.included}
                  </Text>
                ) : null}
              </View>

              {row.profileExpiry ? (
                <View className="gap-1.5">
                  <Text
                    textRole="footnote"
                    className={
                      row.profileExpiry.tone === "expired"
                        ? "font-t3-medium text-danger-foreground"
                        : row.profileExpiry.tone === "warning"
                          ? "font-t3-medium text-warning-foreground"
                          : "text-foreground-muted"
                    }
                  >
                    {row.profileExpiry.label} ·{" "}
                    {new Date(row.profileExpiry.expiresAt).toLocaleString(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </Text>
                  {ratio !== null ? (
                    <View className="h-1.5 w-full overflow-hidden rounded-full bg-subtle-strong">
                      <View
                        className={cn(
                          "h-full rounded-full",
                          row.profileExpiry.tone === "expired"
                            ? "bg-danger"
                            : row.profileExpiry.tone === "warning"
                              ? "bg-warning-foreground"
                              : "bg-emerald-500",
                        )}
                        style={{ width: `${Math.round(ratio * 100)}%` }}
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}

              {row.staged ? (
                <View className="gap-0.5 rounded-xl bg-primary/10 px-3 py-2.5">
                  <Text textRole="footnote" className="font-t3-medium text-primary-text" selectable>
                    Ready to install · {row.staged}
                  </Text>
                  {row.available ? (
                    <Text textRole="footnote" className="text-foreground" selectable>
                      New PRs · {row.available}
                    </Text>
                  ) : null}
                  {row.stagedRenewsProfile && row.stagedProfileExpiry ? (
                    <Text textRole="footnote" className="text-foreground-muted">
                      Renews profile until{" "}
                      {new Date(row.stagedProfileExpiry.expiresAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {row.device === "Mac" && actions.canInstallMac ? (
                <View className="pt-1">
                  <Button
                    tone="primary"
                    label={submitting === "install_mac" ? "Restarting…" : "Restart & install"}
                    icon="arrow.triangle.2.circlepath"
                    loading={submitting === "install_mac"}
                    disabled={submitting !== null}
                    onPress={() => requestAction("install_mac")}
                  />
                </View>
              ) : null}
              {row.device === "iPhone" && actions.canInstallIphone ? (
                <View className="pt-1">
                  <Button
                    tone={row.staged ? "primary" : "secondary"}
                    label={
                      submitting === "install_iphone"
                        ? "Starting…"
                        : row.staged
                          ? "Install on iPhone"
                          : "Update iPhone"
                    }
                    icon="iphone"
                    loading={submitting === "install_iphone"}
                    disabled={submitting !== null}
                    onPress={() => requestAction("install_iphone")}
                  />
                </View>
              ) : null}
            </View>
          );
        })
      )}
      {!unavailable && actions.canCheck ? (
        <View className="px-4 py-3">
          <Button
            tone="secondary"
            label={submitting === "check" ? "Starting…" : "Check updates"}
            icon="arrow.down.circle"
            loading={submitting === "check"}
            disabled={submitting !== null}
            onPress={() => requestAction("check")}
          />
        </View>
      ) : null}
    </ListSection>
  );
}
