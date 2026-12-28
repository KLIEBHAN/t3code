/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import {
  combineWorkGroups,
  EMPTY_WORK_FILTER,
  filterWorkGroups,
  type InboxWorkFilter,
  type InboxWorkItem,
  workFilterOptions,
} from "@t3tools/client-runtime/state/needs-you";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { cn } from "../../lib/cn";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { useProjects, useServerConfigs } from "../../state/entities";
import { inboxWorkAtom, snoozedThreadsAtom } from "../../state/needs-you";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { type InboxActions, NeedsYouRowHeader } from "./NeedsYouRow";

export function InboxWork({
  actions,
  onDecision,
}: {
  actions: InboxActions;
  onDecision: (thread: EnvironmentThreadShell) => void;
}) {
  const activeGroups = useAtomValue(inboxWorkAtom);
  const snoozed = useAtomValue(snoozedThreadsAtom);
  const configs = useServerConfigs();
  const projects = useProjects();
  const openThread = useSelectWorkspaceDetail();
  const openPr = useNavigateToPullRequest();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    label: "stop work agent",
    reportFailure: false,
  });
  const startTurn = useAtomCommand(threadEnvironment.startTurn, {
    label: "retry failed work run",
    reportFailure: false,
  });
  const [filter, setFilter] = useState<InboxWorkFilter>(EMPTY_WORK_FILTER);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const allGroups = combineWorkGroups(activeGroups, snoozed);
  const options = workFilterOptions(allGroups, projects, configs);
  const effectiveFilter: InboxWorkFilter = {
    kind:
      filter.kind !== "all" && !options.kinds.some((entry) => entry.kind === filter.kind)
        ? "all"
        : filter.kind,
    environmentId:
      filter.environmentId !== null &&
      !options.hosts.some((entry) => entry.environmentId === filter.environmentId)
        ? null
        : filter.environmentId,
    projectKey:
      filter.projectKey !== null &&
      !options.projects.some((entry) => entry.key === filter.projectKey)
        ? null
        : filter.projectKey,
  };
  const filteredGroups = filterWorkGroups(allGroups, effectiveFilter);
  const hasFilter =
    effectiveFilter.kind !== "all" ||
    effectiveFilter.environmentId !== null ||
    effectiveFilter.projectKey !== null;

  if (!allGroups.length)
    return (
      <EmptyState
        variant="plain"
        title="No active work"
        detail="Questions, failed runs, running agents, open pull requests and snoozed threads appear here."
      />
    );

  const runStop = async (item: InboxWorkItem) => {
    const { environmentId, id: threadId } = item.thread;
    const key = `stop:${scopedThreadKey(environmentId, threadId)}`;
    if (busyKey !== null) return;
    setBusyKey(key);
    const result = await interruptTurn({ environmentId, input: { threadId } });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert("Could not stop agent", error instanceof Error ? error.message : String(error));
    }
  };

  const runRetry = async (item: InboxWorkItem) => {
    if (item.retryRunId === null) return;
    const { environmentId, id: threadId } = item.thread;
    const key = `retry:${scopedThreadKey(environmentId, threadId)}`;
    if (busyKey !== null) return;
    setBusyKey(key);
    const { messageId } = makeQueuedMessageMetadata();
    const result = await startTurn({
      environmentId,
      input: {
        creationSource: "mobile",
        threadId,
        manualContinuationOfRunId: item.retryRunId,
        message: {
          messageId: MessageId.make(messageId),
          role: "user",
          text: "",
          attachments: [],
        },
        runtimeMode: item.thread.runtimeMode,
        interactionMode: item.thread.interactionMode,
        dispatchMode: "start",
      },
    });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not retry failed run",
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  const runWake = async (item: InboxWorkItem) => {
    const key = `wake:${scopedThreadKey(item.thread.environmentId, item.thread.id)}`;
    if (busyKey !== null) return;
    setBusyKey(key);
    await actions.unsnoozeThread(item.thread);
    setBusyKey(null);
  };

  const visibleProjects = options.projects.filter(
    (project) =>
      effectiveFilter.environmentId === null ||
      project.environmentId === effectiveFilter.environmentId,
  );

  return (
    <View className="gap-4">
      {options.kinds.length > 1 || options.hosts.length > 1 || visibleProjects.length > 1 ? (
        <View className="gap-2">
          {options.kinds.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-2"
            >
              <FilterChip
                label={`All (${options.totalCount})`}
                selected={effectiveFilter.kind === "all"}
                onPress={() => setFilter((current) => ({ ...current, kind: "all" }))}
              />
              {options.kinds.map((entry) => (
                <FilterChip
                  key={entry.kind}
                  label={`${entry.label} (${entry.count})`}
                  selected={effectiveFilter.kind === entry.kind}
                  onPress={() => setFilter((current) => ({ ...current, kind: entry.kind }))}
                />
              ))}
            </ScrollView>
          ) : null}
          {options.hosts.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-2"
            >
              <FilterChip
                label="All machines"
                selected={effectiveFilter.environmentId === null}
                onPress={() =>
                  setFilter((current) => ({ ...current, environmentId: null, projectKey: null }))
                }
              />
              {options.hosts.map((host) => (
                <FilterChip
                  key={host.environmentId}
                  label={`${host.label} (${host.count})`}
                  selected={effectiveFilter.environmentId === host.environmentId}
                  onPress={() =>
                    setFilter((current) => ({
                      ...current,
                      environmentId: host.environmentId,
                      projectKey: null,
                    }))
                  }
                />
              ))}
            </ScrollView>
          ) : null}
          {visibleProjects.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-2"
            >
              <FilterChip
                label="All projects"
                selected={effectiveFilter.projectKey === null}
                onPress={() => setFilter((current) => ({ ...current, projectKey: null }))}
              />
              {visibleProjects.map((project) => (
                <FilterChip
                  key={project.key}
                  label={`${effectiveFilter.environmentId === null ? project.label : project.title} (${project.count})`}
                  selected={effectiveFilter.projectKey === project.key}
                  onPress={() => setFilter((current) => ({ ...current, projectKey: project.key }))}
                />
              ))}
            </ScrollView>
          ) : null}
        </View>
      ) : null}
      {!filteredGroups.length ? (
        <View className="items-center gap-3">
          <EmptyState
            variant="plain"
            title="No matching work"
            detail="Try clearing the project, machine or status filter."
          />
          {hasFilter ? (
            <Button label="Clear filters" onPress={() => setFilter(EMPTY_WORK_FILTER)} />
          ) : null}
        </View>
      ) : (
        filteredGroups.map(({ kind, title, items }) => (
          <ListSection key={kind} separated title={`${title} (${items.length})`}>
            {items.map((item) => {
              const { thread, status, inInbox, links, snoozedUntil } = item;
              const { environmentId, id: threadId } = thread;
              const host =
                configs.size > 1 ? configs.get(environmentId)?.environment.label : undefined;
              const statusText =
                item.kind === "snoozed" && snoozedUntil
                  ? `Until ${new Date(snoozedUntil).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}`
                  : status;
              return (
                <View key={scopedThreadKey(environmentId, threadId)}>
                  <NeedsYouRowHeader
                    thread={thread}
                    actions={actions}
                    since={null}
                    status={
                      <>
                        <Text
                          textRole="footnote"
                          className={
                            inInbox
                              ? "text-primary-text"
                              : thread.runtime?.status === "failed"
                                ? "text-danger-foreground"
                                : "text-foreground-muted"
                          }
                        >
                          {statusText}
                        </Text>{" "}
                        · {host ? `${host} · ` : null}
                      </>
                    }
                    onToggle={() =>
                      inInbox
                        ? onDecision(thread)
                        : openThread({ name: "Thread", params: { environmentId, threadId } })
                    }
                  />
                  <WorkRowDirectActions
                    item={item}
                    busy={busyKey !== null}
                    onStop={() => void runStop(item)}
                    onRetry={() => void runRetry(item)}
                    onWake={() => void runWake(item)}
                  />
                  {links.map((link) => (
                    <Pressable
                      key={link.url}
                      accessibilityRole="link"
                      onPress={() => void openPr(link.url, thread)}
                      className="min-h-[44px] justify-center px-4 active:bg-subtle android:min-h-[48px]"
                    >
                      <Text textRole="footnote" className="text-primary-text">
                        {link.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              );
            })}
          </ListSection>
        ))
      )}
    </View>
  );
}

function FilterChip({
  label,
  selected,
  onPress,
}: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      className={cn(
        "min-h-[44px] items-center justify-center rounded-full px-4 active:opacity-70 android:min-h-[48px]",
        selected ? "bg-primary" : "bg-subtle-strong",
      )}
    >
      <Text
        textRole="footnote"
        className={selected ? "font-t3-medium text-primary-foreground" : "text-foreground"}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function WorkRowDirectActions({
  item,
  busy,
  onStop,
  onRetry,
  onWake,
}: {
  readonly item: InboxWorkItem;
  readonly busy: boolean;
  readonly onStop: () => void;
  readonly onRetry: () => void;
  readonly onWake: () => void;
}) {
  const canOperate = useEnvironmentScope(item.thread.environmentId, AuthOrchestrationOperateScope);
  if (!canOperate) return null;
  if (!item.canStop && item.retryRunId === null && item.kind !== "snoozed") return null;
  return (
    <View className="flex-row flex-wrap gap-2 px-4 pb-3">
      {item.canStop ? (
        <Button label="Stop" icon="stop.fill" tone="secondary" disabled={busy} onPress={onStop} />
      ) : null}
      {item.retryRunId !== null ? (
        <Button
          label="Retry"
          icon="arrow.clockwise"
          tone="secondary"
          disabled={busy}
          onPress={onRetry}
        />
      ) : null}
      {item.kind === "snoozed" ? (
        <Button
          label="Wake now"
          icon="bell.badge"
          tone="secondary"
          disabled={busy}
          onPress={onWake}
        />
      ) : null}
    </View>
  );
}
