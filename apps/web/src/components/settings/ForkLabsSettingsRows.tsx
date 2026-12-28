import {
  DraftCompletionThinking,
  NeedsYouSize,
  settledHistoryRetentionDays,
} from "@t3tools/contracts/settings";

import { useEnvironmentProviders } from "../../state/environments";
import { Kbd } from "../ui/kbd";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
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
/* oxlint-enable t3code/no-untranslated-copy */

export function ForkLabsSettingsRows() {
  return (
    <>
      <DraftCompletionModelRow />
      <DraftCompletionThinkingRow />
      <SuggestionKeysRow />
      <SettledHistoryRetentionRow />
      <AntigravitySessionFilesRow />
      <AntigravitySettledSessionFilesRow />
    </>
  );
}
