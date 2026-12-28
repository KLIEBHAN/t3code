/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { deviceUpdateRows, updateReportUnavailable } from "@t3tools/client-runtime/state/needs-you";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";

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
  const unavailable = updateReportUnavailable(connection?.phase === "connected", config, permitted);
  const { data, error, isPending, isSuccess, refresh } = useEnvironmentQuery(
    unavailable ? null : serverEnvironment.forkDeviceUpdates({ environmentId, input: {} }),
  );
  const host = config.environment.label;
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
      {data === null ? (
        <Text
          textRole="footnote"
          accessibilityLiveRegion="polite"
          className="p-4 text-foreground-muted"
        >
          {status}
        </Text>
      ) : (
        deviceUpdateRows(data).map((row) => (
          <View key={row.device} className="gap-1 px-4 py-3">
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
          </View>
        ))
      )}
    </ListSection>
  );
}
