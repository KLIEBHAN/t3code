import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  DraftCompletionThinking,
  ForkPhonePushEvents,
  NeedsYouSize,
  resolveForkPhonePushSettings,
  settledHistoryRetentionDays,
} from "@t3tools/contracts/settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const CHAT_MODEL = "chat";
const choiceValue = (instanceId: string, model: string) => JSON.stringify([instanceId, model]);

// Fork rows: plain English; translated copy needs keys in upstream's catalogs, which the fork leaves alone.
/* oxlint-disable t3code/no-untranslated-copy -- fork rows stay English */
const SIZE_LABELS: Record<NeedsYouSize, string> = {
  compact: "Compact",
  default: "Default",
  large: "Large",
  max: "Maximum",
};

export function NeedsYouSizeRow() {
  const searchableSetting = useSearchableSetting();
  const setting = searchableSetting("needs-you-size");
  const size = useScopedSettings((settings) => settings.needsYouSize);
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...setting}
      devicePreference
      description="Choose how much space the inbox and expanded replies can use on this device."
      control={
        <Select<NeedsYouSize>
          value={size}
          onValueChange={(next) => {
            if (next !== null) updateSettings({ needsYouSize: next });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={setting.title}>
            <SelectValue>{SIZE_LABELS[size]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {NeedsYouSize.literals.map((value) => (
              <SelectItem key={value} value={value}>
                {SIZE_LABELS[value]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

/**
 * Picks the Pi model, with its provider instance, for completions while typing and
 * for Ctrl+. alternatives. "Like the chat" uses the thread's Pi model, else cpa/cpa-small.
 */
function DraftCompletionModelRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProviders();
  const providers =
    (environment ? providersByEnvironment.get(environment.environmentId) : null) ?? [];
  const piProviders = providers.filter(
    (provider) => String(provider.driver) === "pi" && provider.enabled,
  );
  // The models the composer's picker shows: not hidden, in the user's order.
  const choices = piProviders.flatMap((provider) => {
    const preferences = settings.providerModelPreferences?.[provider.instanceId];
    const hidden = new Set(preferences?.hiddenModels ?? []);
    const order = preferences?.modelOrder ?? [];
    const rank = (slug: string) => {
      const index = order.indexOf(slug);
      return index === -1 ? order.length : index;
    };
    const suffix =
      piProviders.length > 1 ? ` (${provider.displayName ?? provider.instanceId})` : "";
    return provider.models
      .map((model) => model.slug)
      .filter((slug) => slug.includes("/") && !hidden.has(slug))
      .toSorted((a, b) => rank(a) - rank(b))
      .map((slug) => ({
        value: choiceValue(provider.instanceId, slug),
        instanceId: String(provider.instanceId),
        model: slug,
        label: `${slug}${suffix}`,
      }));
  });
  const savedModel = settings.draftCompletionModel?.trim() ?? "";
  const savedInstance = settings.draftCompletionInstanceId?.trim() ?? "";
  const saved = savedModel !== "" && savedInstance !== "";
  const value = saved ? choiceValue(savedInstance, savedModel) : CHAT_MODEL;
  // A saved model that is no longer listed stays selectable.
  const options =
    saved && !choices.some((choice) => choice.value === value)
      ? [{ value, instanceId: savedInstance, model: savedModel, label: savedModel }, ...choices]
      : choices;
  const label = options.find((option) => option.value === value)?.label ?? "Like the chat";
  return (
    <SettingsRow
      serverScoped
      id="draft-completion-model"
      title="Model for suggestions while typing"
      settingKeys={["draftCompletionModel", "draftCompletionInstanceId"]}
      description="Pi model for ghost text and Ctrl+. alternatives. Like the chat uses the chat's Pi model, else cpa/cpa-small. cpa-small and cpa-worker-plus take 2.5 s; claude-haiku-5-5 is faster but garbles drafts."
      control={
        <Select
          value={value}
          onValueChange={(next) => {
            const option = options.find((candidate) => candidate.value === next);
            updateSettings({
              draftCompletionModel: option?.model ?? "",
              draftCompletionInstanceId: option?.instanceId ?? "",
            });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label="Model for suggestions">
            <SelectValue>{label}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value={CHAT_MODEL}>
              Like the chat
            </SelectItem>
            {options.map((option) => (
              <SelectItem hideIndicator key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

const THINKING_LABELS: Record<DraftCompletionThinking, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
};

/**
 * Picks the thinking for completions while typing and Ctrl+. alternatives. Unset shows
 * Off, Pi's default; a model that cannot switch thinking off thinks briefly anyway.
 */
function DraftCompletionThinkingRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const value = settings.draftCompletionThinking ?? "off";
  return (
    <SettingsRow
      serverScoped
      id="draft-completion-thinking"
      title="Thinking for suggestions while typing"
      settingKeys={["draftCompletionThinking"]}
      description="Thinking adds latency, often more than it improves a short suggestion. Off is fastest; a model that always thinks still answers. Needs pi-prompt-autocomplete 0.8.0."
      control={
        <Select
          value={value}
          onValueChange={(next) => {
            const level = DraftCompletionThinking.literals.find((candidate) => candidate === next);
            if (level !== undefined) updateSettings({ draftCompletionThinking: level });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label="Thinking for suggestions">
            <SelectValue>{THINKING_LABELS[value]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {DraftCompletionThinking.literals.map((level) => (
              <SelectItem hideIndicator key={level} value={level}>
                {THINKING_LABELS[level]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

const SUGGESTION_KEYS = [
  { keys: ["Tab"], action: "accept" },
  { keys: ["Alt", "→"], action: "accept a word" },
  { keys: ["Esc"], action: "dismiss" },
  { keys: ["Ctrl", "."], action: "next alternative" },
  { keys: ["Ctrl", ","], action: "previous alternative" },
  { keys: ["Ctrl", "Shift", "."], action: "fresh suggestions" },
] as const;

/** Lists the composer keys for suggestions; they work in the composer, also while a turn runs. */
function SuggestionKeysRow() {
  return (
    <SettingsRow
      id="suggestion-keys"
      title="Keys for suggestions"
      description="In the composer. Ctrl+. and Ctrl+Shift+. also work while a turn runs."
      control={
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 text-xs">
          {SUGGESTION_KEYS.map(({ keys, action }) => (
            <div key={action} className="contents">
              <dt className="flex justify-end gap-0.5">
                {keys.map((key) => (
                  <Kbd key={key} variant="outline">
                    {key}
                  </Kbd>
                ))}
              </dt>
              <dd className="text-muted-foreground">{action}</dd>
            </div>
          ))}
        </dl>
      }
    />
  );
}

const KEEP_HISTORY = "keep";
const HISTORY_RETENTION_DAYS = [7, 14, 30, 90];

/** Picks after how many settled days the server trims a thread's history. */
function SettledHistoryRetentionRow() {
  const days = settledHistoryRetentionDays(useScopedSettings());
  const updateSettings = useUpdateScopedSettings();
  const label = (value: number) => `After ${value} days`;
  return (
    <SettingsRow
      serverScoped
      id="settled-history-retention"
      title="Trim history of settled threads"
      settingKeys={["settledHistoryRetentionDays"]}
      description="Keeps the database small: a thread settled and unchanged this long loses its subagent threads, images in tool results, and all but the end of long tool output, for good. Messages and diffs stay."
      control={
        <Select
          value={days === null ? KEEP_HISTORY : String(days)}
          onValueChange={(next) => {
            if (next === null) return;
            updateSettings({
              settledHistoryRetentionDays: next === KEEP_HISTORY ? null : Number(next),
            });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label="Trim history">
            <SelectValue>{days === null ? "Never" : label(days)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value={KEEP_HISTORY}>
              Never
            </SelectItem>
            {HISTORY_RETENTION_DAYS.map((value) => (
              <SelectItem hideIndicator key={value} value={String(value)}>
                {label(value)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

/** Turns on the pass that removes the Antigravity session files of deleted threads. */
function AntigravitySessionFilesRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      id="antigravity-session-files"
      title="Delete Antigravity session files with deleted threads"
      settingKeys={["antigravitySessionFilesOnDelete"]}
      description="Frees disk space: a day after a thread is deleted, its Antigravity session is removed for good. The session's database stays while the usage history counts it. Other sessions stay."
      control={
        <ScopedSwitch
          settingKeys={["antigravitySessionFilesOnDelete"]}
          checked={settings.antigravitySessionFilesOnDelete === true}
          onCheckedChange={(checked) =>
            updateSettings({ antigravitySessionFilesOnDelete: Boolean(checked) })
          }
          aria-label="Delete Antigravity session files with deleted threads"
        />
      }
    />
  );
}

/** Turns on the pass that removes the Antigravity session files of long-settled threads. */
function AntigravitySettledSessionFilesRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      id="antigravity-settled-session-files"
      title="Delete Antigravity session files of settled threads"
      settingKeys={["antigravitySessionFilesOnSettle"]}
      description="Frees disk space: after the trim age, a settled thread loses its Antigravity brain and subagent details; its database stays while usage counts it. Off when trim is Never."
      control={
        <ScopedSwitch
          settingKeys={["antigravitySessionFilesOnSettle"]}
          checked={settings.antigravitySessionFilesOnSettle === true}
          onCheckedChange={(checked) =>
            updateSettings({ antigravitySessionFilesOnSettle: Boolean(checked) })
          }
          aria-label="Delete Antigravity session files of settled threads"
        />
      }
    />
  );
}
const PHONE_PUSH_EVENT_LABELS: Record<ForkPhonePushEvents, string> = {
  needed: "Approvals, questions & failures",
  all: "Also finished threads & PR updates",
};

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const formatHour = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** Configures server-side Bark/ntfy phone alerts with quiet hours and per-project muting. */
function ForkPhonePushRows() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment } = useSettingsScope();
  const allProjects = useProjects();
  const testPush = useAtomCommand(serverEnvironment.testForkPhonePush);
  const [testing, setTesting] = useState(false);

  const push = resolveForkPhonePushSettings(settings);
  const environmentId = environment?.environmentId;
  const canWrite = useEnvironmentScope(environmentId ?? null, AuthSettingsWriteScope);
  const canTestPush =
    environmentId !== undefined && canWrite && environment?.serverConfig?.forkPhonePush === true;
  const projects =
    environmentId === undefined
      ? []
      : allProjects
          .filter((project) => project.environmentId === environmentId)
          .toSorted((a, b) => a.title.localeCompare(b.title));

  const patchPush = (partial: Partial<typeof push>) =>
    updateSettings({ forkPhonePush: { ...push, ...partial } });

  const toggleMutedProject = (projectId: (typeof projects)[number]["id"]) => {
    const next = push.mutedProjectIds.includes(projectId)
      ? push.mutedProjectIds.filter((id) => id !== projectId)
      : [...push.mutedProjectIds, projectId];
    patchPush({ mutedProjectIds: next });
  };

  const sendTest = async () => {
    if (environmentId === undefined || testing) return;
    setTesting(true);
    const result = await testPush({ environmentId, input: {} });
    setTesting(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Test push failed",
        description: failure instanceof Error ? failure.message : String(failure),
      });
      return;
    }
    toastManager.add({
      type: result.value.delivered ? "info" : "warning",
      title: result.value.delivered ? "Test push sent" : "Test push not delivered",
      description: result.value.message,
    });
  };

  return (
    <>
      <SettingsRow
        serverScoped
        id="fork-phone-push"
        title="Phone push notifications (Bark / ntfy)"
        settingKeys={["forkPhonePush"]}
        description="Pushes approvals, questions, and failed runs from this Mac to your phone through the local Bark/ntfy senders set up by scripts/fork/setup.sh. Bursts are combined."
        control={
          <div className="flex items-center gap-2">
            {canTestPush && (
              <Button
                size="sm"
                variant="outline"
                disabled={testing}
                onClick={() => void sendTest()}
              >
                {testing ? "Sending…" : "Send test"}
              </Button>
            )}
            <ScopedSwitch
              settingKeys={["forkPhonePush"]}
              checked={push.enabled}
              onCheckedChange={(checked) => patchPush({ enabled: Boolean(checked) })}
              aria-label="Phone push notifications (Bark / ntfy)"
            />
          </div>
        }
      />
      {push.enabled && (
        <>
          <SettingsRow
            serverScoped
            id="fork-phone-push-events"
            title="Phone push events"
            settingKeys={["forkPhonePush"]}
            description="Choose whether only urgent events or also finished threads and completed PR watches push to your phone."
            control={
              <Select
                value={push.events}
                onValueChange={(next) => {
                  const mode = ForkPhonePushEvents.literals.find((candidate) => candidate === next);
                  if (mode !== undefined) patchPush({ events: mode });
                }}
              >
                <SelectTrigger size="sm" className="w-full sm:w-64" aria-label="Phone push events">
                  <SelectValue>{PHONE_PUSH_EVENT_LABELS[push.events]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {ForkPhonePushEvents.literals.map((mode) => (
                    <SelectItem hideIndicator key={mode} value={mode}>
                      {PHONE_PUSH_EVENT_LABELS[mode]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            serverScoped
            id="fork-phone-push-skip-active"
            title="Skip phone push while active in T3 Code"
            settingKeys={["forkPhonePush"]}
            description="Suppresses phone pushes whenever a desktop, web, or mobile client is actively open in the foreground."
            control={
              <ScopedSwitch
                settingKeys={["forkPhonePush"]}
                checked={push.skipWhenActive}
                onCheckedChange={(checked) => patchPush({ skipWhenActive: Boolean(checked) })}
                aria-label="Skip phone push while active in T3 Code"
              />
            }
          />
          <SettingsRow
            serverScoped
            id="fork-phone-push-quiet-hours"
            title="Phone push quiet hours"
            settingKeys={["forkPhonePush"]}
            description="Pauses phone pushes during local quiet hours on this Mac."
            control={
              <div className="flex flex-wrap items-center justify-end gap-2">
                {push.quietHoursEnabled && (
                  <>
                    <Select
                      value={String(push.quietStartHour)}
                      onValueChange={(next) => {
                        if (next !== null) patchPush({ quietStartHour: Number(next) });
                      }}
                    >
                      <SelectTrigger size="sm" className="w-24" aria-label="Quiet hours start">
                        <SelectValue>{formatHour(push.quietStartHour)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {HOURS.map((hour) => (
                          <SelectItem hideIndicator key={hour} value={String(hour)}>
                            {formatHour(hour)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    <span className="text-xs text-muted-foreground">to</span>
                    <Select
                      value={String(push.quietEndHour)}
                      onValueChange={(next) => {
                        if (next !== null) patchPush({ quietEndHour: Number(next) });
                      }}
                    >
                      <SelectTrigger size="sm" className="w-24" aria-label="Quiet hours end">
                        <SelectValue>{formatHour(push.quietEndHour)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {HOURS.map((hour) => (
                          <SelectItem hideIndicator key={hour} value={String(hour)}>
                            {formatHour(hour)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </>
                )}
                <ScopedSwitch
                  settingKeys={["forkPhonePush"]}
                  checked={push.quietHoursEnabled}
                  onCheckedChange={(checked) => patchPush({ quietHoursEnabled: Boolean(checked) })}
                  aria-label="Phone push quiet hours"
                />
              </div>
            }
          />
          {push.quietHoursEnabled && (
            <SettingsRow
              serverScoped
              id="fork-phone-push-quiet-urgent"
              title="Allow approvals and failures during quiet hours"
              settingKeys={["forkPhonePush"]}
              description="Still send urgent approvals, questions, and failed runs during quiet hours."
              control={
                <ScopedSwitch
                  settingKeys={["forkPhonePush"]}
                  checked={push.allowUrgentDuringQuiet}
                  onCheckedChange={(checked) =>
                    patchPush({ allowUrgentDuringQuiet: Boolean(checked) })
                  }
                  aria-label="Allow approvals and failures during quiet hours"
                />
              }
            />
          )}
          {projects.length > 0 && (
            <SettingsRow
              serverScoped
              id="fork-phone-push-muted-projects"
              title="Muted projects for phone push"
              settingKeys={["forkPhonePush"]}
              description="Click a project to mute or unmute its phone pushes on this Mac."
              control={
                <div className="flex max-w-md flex-wrap justify-end gap-1.5">
                  {projects.map((project) => {
                    const muted = push.mutedProjectIds.includes(project.id);
                    return (
                      <Button
                        key={project.id}
                        size="xs"
                        variant={muted ? "secondary" : "outline"}
                        aria-pressed={muted}
                        onClick={() => toggleMutedProject(project.id)}
                      >
                        {muted ? `Muted · ${project.title}` : project.title}
                      </Button>
                    );
                  })}
                </div>
              }
            />
          )}
        </>
      )}
    </>
  );
}
/* oxlint-enable t3code/no-untranslated-copy */

export function ForkLabsSettingsRows() {
  return (
    <>
      <DraftCompletionModelRow />
      <DraftCompletionThinkingRow />
      <SuggestionKeysRow />
      <ForkPhonePushRows />
      <SettledHistoryRetentionRow />
      <AntigravitySessionFilesRow />
      <AntigravitySettledSessionFilesRow />
    </>
  );
}
