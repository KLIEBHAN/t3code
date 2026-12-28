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
import { useNowMinuteMs } from "../../lib/clock";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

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
      {!unavailable && actions.canCheck ? (
        <View className="px-4 py-3">
          <Button
            label={submitting === "check" ? "Starting…" : "Check updates"}
            icon="arrow.down.circle"
            loading={submitting === "check"}
            disabled={submitting !== null}
            onPress={() => requestAction("check")}
          />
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
        deviceUpdateRows(data, nowMs).map((row) => (
          <View key={row.device} className="gap-1.5 px-4 py-3">
            <View className="flex-row items-center gap-2">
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
            <Text textRole="footnote" selectable>
              {row.included ? `Installed · ${row.installed}` : row.installed}
            </Text>
            {row.included ? (
              <Text textRole="footnote" className="text-foreground-muted" selectable>
                Included PRs · {row.included}
              </Text>
            ) : null}
            {row.profileExpiry ? (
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
            ) : null}
            {row.staged ? (
              <Text textRole="footnote" className="font-t3-medium text-primary-text" selectable>
                Ready to install · {row.staged}
              </Text>
            ) : (
              <Text textRole="footnote" className="text-foreground-muted">
                No update staged
              </Text>
            )}
            {row.available ? (
              <Text textRole="footnote" className="text-foreground-muted" selectable>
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
            {row.device === "Mac" && actions.canInstallMac ? (
              <View className="pt-1.5">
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
              <View className="pt-1.5">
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
        ))
      )}
    </ListSection>
  );
}
