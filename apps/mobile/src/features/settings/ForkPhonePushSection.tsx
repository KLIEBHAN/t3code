// Fork: Settings > Labs controls for server-side Bark/ntfy phone push notifications on mobile.
/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { resolveForkPhonePushSettings } from "@t3tools/contracts/settings";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const formatHour = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

type ActiveSheet = {
  readonly kind: "quietStart" | "quietEnd" | "mutedProjects";
  readonly environmentId: EnvironmentId;
};

export function ForkPhonePushSection() {
  const { environments } = useEnvironments();
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const allProjects = useProjects();
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  const writable = useEnvironmentsWithScope(connected, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "forkPhonePush update",
    reportFailure: true,
  });
  const testPush = useAtomCommand(serverEnvironment.testForkPhonePush, {
    label: "forkPhonePush test",
    reportFailure: false,
  });
  const [testingEnv, setTestingEnv] = useState<EnvironmentId | null>(null);
  const [sheet, setSheet] = useState<ActiveSheet | null>(null);

  if (connected.length === 0) return null;

  const sheetEnv =
    sheet !== null
      ? (connected.find((entry) => entry.environmentId === sheet.environmentId) ?? null)
      : null;
  const sheetSettings =
    sheetEnv !== null
      ? (serverConfigs.get(sheetEnv.environmentId)?.settings ?? sheetEnv.serverConfig?.settings)
      : undefined;
  const sheetPush = resolveForkPhonePushSettings(sheetSettings);
  const sheetProjects =
    sheetEnv === null
      ? []
      : allProjects
          .filter((project) => project.environmentId === sheetEnv.environmentId)
          .sort((a, b) => a.title.localeCompare(b.title));

  const savePush = (
    environmentId: EnvironmentId,
    current: ReturnType<typeof resolveForkPhonePushSettings>,
    partial: Partial<ReturnType<typeof resolveForkPhonePushSettings>>,
  ) =>
    void updateSettings({
      environmentId,
      input: {
        patch: {
          forkPhonePush: {
            ...current,
            ...partial,
          },
        },
      },
    });

  const runTest = async (environmentId: EnvironmentId, label: string) => {
    if (testingEnv !== null) return;
    setTestingEnv(environmentId);
    const result = await testPush({ environmentId, input: {} });
    setTestingEnv(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        `Test push failed on ${label}`,
        failure instanceof Error ? failure.message : String(failure),
      );
      return;
    }
    Dialog.alert(
      result.value.delivered ? `Test push sent from ${label}` : `Test push not delivered`,
      result.value.message,
    );
  };

  return (
    <View className="gap-3">
      {connected.map((environment) => {
        const config = serverConfigs.get(environment.environmentId) ?? environment.serverConfig;
        const push = resolveForkPhonePushSettings(config?.settings);
        const canWrite = writable.has(environment.environmentId);
        const hostProjects = allProjects.filter(
          (project) => project.environmentId === environment.environmentId,
        );
        const mutedCount = push.mutedProjectIds.length;
        return (
          <SettingsSection
            key={environment.environmentId}
            title={
              connected.length > 1
                ? `Phone push · ${environment.label}`
                : "Phone push (Bark / ntfy)"
            }
          >
            <SettingsSwitchRow
              icon="bell.badge"
              label="Enable phone push"
              value={push.enabled}
              disabled={!canWrite}
              onValueChange={(value) =>
                savePush(environment.environmentId, push, { enabled: value })
              }
            />
            {push.enabled ? (
              <>
                <SettingsSwitchRow
                  icon="checkmark.circle"
                  label="Include finished threads"
                  value={push.events === "all"}
                  disabled={!canWrite}
                  onValueChange={(value) =>
                    savePush(environment.environmentId, push, {
                      events: value ? "all" : "needed",
                    })
                  }
                />
                <SettingsSwitchRow
                  icon="eye.slash"
                  label="Skip while active in app"
                  value={push.skipWhenActive}
                  disabled={!canWrite}
                  onValueChange={(value) =>
                    savePush(environment.environmentId, push, { skipWhenActive: value })
                  }
                />
                <SettingsSwitchRow
                  icon="moon"
                  label="Quiet hours"
                  subtitle={`${formatHour(push.quietStartHour)} to ${formatHour(push.quietEndHour)}`}
                  value={push.quietHoursEnabled}
                  disabled={!canWrite}
                  onValueChange={(value) =>
                    savePush(environment.environmentId, push, { quietHoursEnabled: value })
                  }
                />
                {push.quietHoursEnabled ? (
                  <>
                    <ListRow
                      icon="clock"
                      label="Quiet hours start"
                      detail={formatHour(push.quietStartHour)}
                      disabled={!canWrite}
                      onPress={() =>
                        setSheet({ kind: "quietStart", environmentId: environment.environmentId })
                      }
                    />
                    <ListRow
                      icon="clock"
                      label="Quiet hours end"
                      detail={formatHour(push.quietEndHour)}
                      disabled={!canWrite}
                      onPress={() =>
                        setSheet({ kind: "quietEnd", environmentId: environment.environmentId })
                      }
                    />
                    <SettingsSwitchRow
                      icon="exclamationmark.triangle"
                      label="Allow urgent during quiet hours"
                      value={push.allowUrgentDuringQuiet}
                      disabled={!canWrite}
                      onValueChange={(value) =>
                        savePush(environment.environmentId, push, {
                          allowUrgentDuringQuiet: value,
                        })
                      }
                    />
                  </>
                ) : null}
                {hostProjects.length > 0 ? (
                  <ListRow
                    icon="folder"
                    label="Muted projects"
                    detail={mutedCount === 0 ? "None" : `${mutedCount} muted`}
                    disabled={!canWrite}
                    onPress={() =>
                      setSheet({ kind: "mutedProjects", environmentId: environment.environmentId })
                    }
                  />
                ) : null}
              </>
            ) : null}
            {config?.forkPhonePush === true ? (
              <ListActionRow
                icon="bell.badge"
                label="Send test push"
                disabled={!canWrite || testingEnv !== null}
                loading={testingEnv === environment.environmentId}
                onPress={() => void runTest(environment.environmentId, environment.label)}
              />
            ) : null}
          </SettingsSection>
        );
      })}
      <Text className="px-2 text-sm text-foreground-muted">
        Uses each Mac’s local Bark and ntfy senders copied by scripts/fork/setup.sh. Rapid bursts
        are grouped into one alert.
      </Text>
      <Sheet
        open={sheet !== null && sheetEnv !== null}
        title={
          sheet?.kind === "quietStart"
            ? "Quiet hours start"
            : sheet?.kind === "quietEnd"
              ? "Quiet hours end"
              : "Muted projects"
        }
        onClose={() => setSheet(null)}
      >
        <ScrollView className="flex-1" contentContainerClassName="px-5 py-4">
          {sheet !== null && sheetEnv !== null ? (
            sheet.kind === "mutedProjects" ? (
              <ListSection separated>
                {sheetProjects.map((project) => {
                  const muted = sheetPush.mutedProjectIds.includes(project.id);
                  const toggle = (projectId: ProjectId) => {
                    const next = muted
                      ? sheetPush.mutedProjectIds.filter((id) => id !== projectId)
                      : [...sheetPush.mutedProjectIds, projectId];
                    savePush(sheetEnv.environmentId, sheetPush, { mutedProjectIds: next });
                  };
                  return (
                    <ListChoiceRow
                      key={project.id}
                      label={project.title}
                      selected={muted}
                      onPress={() => toggle(project.id)}
                    />
                  );
                })}
              </ListSection>
            ) : (
              <ListSection separated>
                {HOURS.map((hour) => {
                  const selected =
                    sheet.kind === "quietStart"
                      ? sheetPush.quietStartHour === hour
                      : sheetPush.quietEndHour === hour;
                  return (
                    <ListChoiceRow
                      key={hour}
                      label={formatHour(hour)}
                      selected={selected}
                      onPress={() => {
                        savePush(
                          sheetEnv.environmentId,
                          sheetPush,
                          sheet.kind === "quietStart"
                            ? { quietStartHour: hour }
                            : { quietEndHour: hour },
                        );
                        setSheet(null);
                      }}
                    />
                  );
                })}
              </ListSection>
            )
          ) : null}
        </ScrollView>
      </Sheet>
    </View>
  );
}
