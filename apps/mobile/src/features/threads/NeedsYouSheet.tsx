/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { latestExchange, turnItemMessages } from "@t3tools/client-runtime/state/draft-completion";
import {
  combineWorkGroups,
  inboxModelName,
  inboxRows,
  inboxSections,
  needsYouTabSummary,
  NO_OPEN_ROW,
  replyIsComposerCommand,
  waitingSince,
  type InboxOpenRow,
  type InboxSection,
} from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type ComponentRef, useRef, useState } from "react";
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  type TextInputInstance,
  View,
} from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useReduceMotionEnabled } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useProject, useServerConfigs } from "../../state/entities";
import {
  finishedUnreadThreadsAtom,
  inboxWorkAtom,
  snoozedThreadsAtom,
  threadsNeedingYouAtom,
} from "../../state/needs-you";
import { useEnvironmentScope } from "../../state/session";
import {
  clearThreadComposerError,
  setThreadComposerError,
  threadComposerErrorsAtom,
} from "../../state/thread-composer-error";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearComposerDraftContent,
  flushComposerDrafts,
  mergeComposerDraftContent,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { useThreadUndoNotice } from "../home/thread-undo-notice";
import { useThreadListActions } from "../home/useThreadListActions";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ComposerSuggestionBar } from "./ComposerSuggestionBar";
import { InboxUpdates } from "./InboxUpdates";
import { InboxWork } from "./InboxWork";
import { NeedsYouReplyField } from "./NeedsYouReplyField";
import {
  type InboxActions,
  NeedsYouRowHeader,
  NeedsYouTriageMenuButton,
  SecondTapGuard,
  ThreadMarkdown,
} from "./NeedsYouRow";
import { useThreadSuggestions } from "./useThreadSuggestions";
import { WaitingThreadDetail } from "./WaitingThreadRow";

const ANSWER_MAX_HEIGHT = 320;
const LIST_PADDING_TOP = 8;
const ENTER = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const EXIT = FadeOut.duration(100).reduceMotion(ReduceMotion.System);
const INITIAL_SCAN_ROW: InboxOpenRow = { ...NO_OPEN_ROW, open: null };

/**
 * Fork: master-detail triage sheet. Starts on a clean scan list, opens a full-height detail view
 * when a thread is selected, and advances automatically to the next notification once handled.
 */
export function NeedsYouSheet() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const paddingBottom = Math.max(insets.bottom, 18) + 18;
  const reduceMotion = useReduceMotionEnabled();
  const actions = useThreadListActions();
  const notice = useThreadUndoNotice();
  const [section, setSection] = useState<InboxSection>("Inbox");
  const [stored, setRow] = useState<InboxOpenRow>(INITIAL_SCAN_ROW);
  const waitingThreads = useAtomValue(threadsNeedingYouAtom);
  const finishedThreads = useAtomValue(finishedUnreadThreadsAtom);
  const activeWorkGroups = useAtomValue(inboxWorkAtom);
  const snoozedThreads = useAtomValue(snoozedThreadsAtom);
  const composerErrors = useAtomValue(threadComposerErrorsAtom);
  const { row, waiting, finished, shortcuts, select, reveal } = inboxRows(
    stored,
    waitingThreads,
    finishedThreads,
    "mobile",
    composerErrors,
  );
  if (row !== stored) setRow(row);
  const allWorkGroups = combineWorkGroups(activeWorkGroups, snoozedThreads);
  const tabSummary = needsYouTabSummary(waiting.length, finished.length, allWorkGroups);
  const activeEntry =
    section === "Inbox" && row.open != null
      ? (waiting.find((entry) => entry.key === row.open) ??
        finished.find((entry) => entry.key === row.open) ??
        null)
      : null;

  const scroll = useRef<ComponentRef<typeof ScreenScrollView>>(null);
  const scrollOffset = useRef(0);
  const scrollBy = (distance: number, animated: boolean) =>
    scroll.current?.scrollTo({ y: Math.max(0, scrollOffset.current + distance), animated });

  const openDetail = (key: string) => {
    Keyboard.dismiss();
    setRow(select(key, true));
    scroll.current?.scrollTo({ y: 0, animated: false });
  };

  const closeDetail = () => {
    Keyboard.dismiss();
    setRow(select(null, false));
  };

  const rowMotion = reduceMotion ? {} : { entering: ENTER, exiting: EXIT };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title="Needs you"
        onClose={() => navigation.goBack()}
        trailing={
          notice || shortcuts.length > 0 ? (
            <View className="flex-row items-center">
              {shortcuts.map((shortcut) => (
                <Animated.View
                  key={shortcut.kind}
                  entering={reduceMotion ? undefined : ENTER}
                  accessibilityLiveRegion="polite"
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={shortcut.label}
                    onPress={() => {
                      setSection("Inbox");
                      setRow(shortcut.jump());
                    }}
                    className="min-h-[44px] min-w-[44px] items-center justify-center px-2 active:opacity-70 android:min-h-[48px]"
                  >
                    {shortcut.kind !== "arrivals" &&
                    (shortcuts.length > 2 || (shortcuts.length > 1 && notice)) ? (
                      <SymbolView
                        name={shortcut.kind === "back" ? "arrow.left" : "arrow.uturn.backward"}
                        size={18}
                        tintColorClassName="accent-primary-text"
                      />
                    ) : (
                      <Text textRole="footnote" className="font-t3-medium text-primary-text">
                        {shortcut.compact}
                      </Text>
                    )}
                  </Pressable>
                </Animated.View>
              ))}
              {notice ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void notice.undo()}
                  className="min-h-[44px] min-w-[44px] items-center justify-center px-2 active:opacity-70 android:min-h-[48px]"
                >
                  <Text textRole="footnote" className="font-t3-medium text-primary-text">
                    Undo ({notice.count ?? 1})
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null
        }
      />
      <ScreenContent avoidsKeyboard>
        <ScreenScrollView
          key={activeEntry ? `detail:${activeEntry.key}` : `section:${section}`}
          ref={scroll}
          style={{ flex: 1 }}
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          scrollToOverflowEnabled
          keyboardShouldPersistTaps={Platform.OS === "ios" ? "always" : "handled"}
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "none"}
          scrollEventThrottle={16}
          onScroll={({ nativeEvent }) => {
            scrollOffset.current = nativeEvent.contentOffset.y;
          }}
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: LIST_PADDING_TOP,
            paddingBottom,
          }}
        >
          {activeEntry ? (
            <MobileInboxDetail
              entry={activeEntry}
              actions={actions}
              onBack={closeDetail}
              onGrow={(height) => scrollBy(height, false)}
            />
          ) : (
            <View className="gap-5">
              <View className="flex-row rounded-full bg-subtle-strong p-1">
                {inboxSections.map(({ value, label }) => {
                  const selected = section === value;
                  const count =
                    value === "Inbox"
                      ? tabSummary.inboxWaiting > 0
                        ? tabSummary.inboxWaiting
                        : tabSummary.inboxFinished
                      : value === "Work"
                        ? tabSummary.workFailed > 0
                          ? tabSummary.workFailed
                          : tabSummary.workTotal
                        : 0;
                  const display = count > 0 ? `${label} (${count})` : label;
                  return (
                    <Pressable
                      key={value}
                      accessibilityRole={Platform.OS === "ios" ? "button" : "tab"}
                      accessibilityLabel={display}
                      accessibilityState={{ selected }}
                      className={cn(
                        "min-h-[48px] flex-1 items-center justify-center rounded-full px-2 active:opacity-60",
                        selected && "bg-primary",
                      )}
                      onPress={() => {
                        if (value === section) return;
                        Keyboard.dismiss();
                        setSection(value);
                      }}
                    >
                      <Text
                        textRole="footnote"
                        numberOfLines={1}
                        className={
                          selected ? "font-t3-medium text-primary-foreground" : "text-foreground"
                        }
                      >
                        {display}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {section === "Updates" ? (
                <InboxUpdates />
              ) : section === "Work" ? (
                <InboxWork
                  actions={actions}
                  onDecision={(thread) => {
                    setRow(reveal(thread));
                    setSection("Inbox");
                  }}
                />
              ) : (
                <>
                  {waiting.length + finished.length === 0 ? (
                    <Animated.View entering={rowMotion.entering}>
                      <EmptyState
                        variant="plain"
                        title="Nothing needs you"
                        detail="When a thread asks a question, needs an approval or finishes, it shows here."
                      />
                    </Animated.View>
                  ) : null}
                  {waiting.length === 0 ? null : (
                    <ListSection separated title={`Waiting for you (${waiting.length})`}>
                      {waiting.map(({ key, thread }) => {
                        const approval = resolveThreadRequest(thread) === "approval";
                        return (
                          <NeedsYouRowHeader
                            key={key}
                            thread={thread}
                            actions={actions}
                            dotTone="warning"
                            since={new Date(waitingSince(thread)).toISOString()}
                            status={
                              <Text
                                textRole="footnote"
                                className={
                                  approval
                                    ? "font-t3-medium text-warning-foreground"
                                    : "font-t3-medium text-adaptive-indigo-600-300"
                                }
                              >
                                {approval ? "Approval · " : "Question · "}
                              </Text>
                            }
                            onToggle={() => openDetail(key)}
                          />
                        );
                      })}
                    </ListSection>
                  )}
                  {finished.length === 0 ? null : (
                    <ListSection separated title={`Finished (${finished.length})`}>
                      {finished.map(({ key, thread }) => {
                        const threadKey = scopedThreadKey(thread.environmentId, thread.id);
                        const sendError = composerErrors[threadKey]?.message;
                        return (
                          <View key={key}>
                            <NeedsYouRowHeader
                              thread={thread}
                              actions={actions}
                              dotTone="muted"
                              since={thread.latestRun?.completedAt}
                              onToggle={() => openDetail(key)}
                            />
                            {sendError === undefined ? null : (
                              <Text
                                textRole="footnote"
                                accessibilityRole="alert"
                                className="px-4 pb-3 text-danger-foreground"
                              >
                                {sendError}
                              </Text>
                            )}
                          </View>
                        );
                      })}
                    </ListSection>
                  )}
                </>
              )}
            </View>
          )}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}

function MobileInboxDetail({
  entry,
  actions,
  onBack,
  onGrow,
}: {
  readonly entry: { key: string; thread: EnvironmentThreadShell; waiting: boolean };
  readonly actions: InboxActions;
  readonly onBack: () => void;
  readonly onGrow: (height: number) => void;
}) {
  const { thread, waiting } = entry;
  const { environmentId, projectId, id: threadId } = thread;
  const project = useProject({ environmentId, projectId });
  const configs = useServerConfigs();
  const config = configs.get(environmentId);
  const host = configs.size > 1 ? config?.environment.label : undefined;
  const model = inboxModelName(thread, config?.providers);
  const approval = waiting && resolveThreadRequest(thread) === "approval";
  const statusLabel = approval ? "Approval" : waiting ? "Question" : "Finished";
  const timestamp = waiting
    ? new Date(waitingSince(thread)).toISOString()
    : thread.latestRun?.completedAt;
  const threadKey = scopedThreadKey(environmentId, threadId);
  const sendError = useAtomValue(threadComposerErrorsAtom, (errors) => errors[threadKey]?.message);

  return (
    <View className="gap-4">
      <View className="flex-row items-center justify-between gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to Inbox list"
          onPress={onBack}
          className="min-h-[44px] flex-row items-center gap-1.5 rounded-full bg-subtle-strong px-3.5 active:opacity-70 android:min-h-[48px]"
        >
          <SymbolView name="chevron.left" size={14} tintColorClassName="accent-foreground" />
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            Inbox
          </Text>
        </Pressable>
        <NeedsYouTriageMenuButton thread={thread} actions={actions} />
      </View>

      <View className="gap-1">
        <Text textRole="headline" className="font-t3-semibold text-foreground">
          {thread.title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          <Text
            textRole="footnote"
            className={
              approval
                ? "font-t3-medium text-warning-foreground"
                : waiting
                  ? "font-t3-medium text-adaptive-indigo-600-300"
                  : "font-t3-medium text-foreground-muted"
            }
          >
            {statusLabel}
          </Text>
          {project ? ` · ${project.title}` : ""}
          {model ? ` · ${model}` : ""}
          {host ? ` · ${host}` : ""}
          {timestamp ? " · " : ""}
          {timestamp ? <RelativeTime timestamp={timestamp} /> : null}
        </Text>
      </View>

      {sendError === undefined ? null : (
        <Text textRole="footnote" accessibilityRole="alert" className="text-danger-foreground">
          {sendError}
        </Text>
      )}

      {waiting ? (
        <WaitingThreadDetail thread={thread} onGrow={onGrow} />
      ) : (
        <SecondTapGuard>
          <FinishedAnswer thread={thread} onGrow={onGrow} />
        </SecondTapGuard>
      )}
    </View>
  );
}

function FinishedAnswer({
  thread,
  onGrow,
}: {
  thread: EnvironmentThreadShell;
  onGrow: (height: number) => void;
}) {
  const { environmentId, id: threadId } = thread;
  const threadKey = scopedThreadKey(environmentId, threadId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const selectDetail = useSelectWorkspaceDetail();
  const visit = useAtomCommand(threadEnvironment.visit, "mark thread as read");
  const items = useAtomValue(
    environmentThreadDetails.visibleTurnItemsAtom({ environmentId, threadId }),
  );
  const { lastAssistant } = latestExchange(turnItemMessages(items));
  const draft = useComposerDraft(threadKey);
  const needsComposer =
    draft.attachments.length > 0 || draft.context !== undefined || draft.freshContext === true;
  const command = replyIsComposerCommand(draft.text);
  const suggestions = useThreadSuggestions(thread, {
    draftKey: threadKey,
    draft: draft.text,
    enabled: !needsComposer,
  });
  const input = useRef<TextInputInstance>(null);
  const replyHeight = useRef(0);
  const answer = useRef<ComponentRef<typeof ScrollView>>(null);
  const reading = useRef(false);

  const openThread = () => selectDetail({ name: "Thread", params: { environmentId, threadId } });
  const setText = (text: string) => setComposerDraftText(threadKey, text);
  const accept = (text: string | null) => {
    if (text !== null) setText(text);
  };
  const send = (text: string) => {
    const { commandId, messageId, createdAt } = makeQueuedMessageMetadata();
    clearThreadComposerError(threadKey);
    const queued = enqueueThreadOutboxMessage({
      environmentId,
      threadId,
      messageId: MessageId.make(messageId),
      commandId: CommandId.make(commandId),
      text,
      attachments: [],
      ...(draft.modelSelection ? { modelSelection: draft.modelSelection } : {}),
      ...(draft.runtimeMode ? { runtimeMode: draft.runtimeMode } : {}),
      createdAt,
    });
    clearComposerDraftContent(threadKey);
    queued.then(
      () => {
        flushComposerDrafts().catch((error) => {
          console.warn("[needs-you] failed to persist a sent draft", error);
        });
      },
      () => {
        mergeComposerDraftContent(threadKey, { text, attachments: [] }).catch(() => {});
        setThreadComposerError(threadKey, "Couldn't save your reply. Try again.");
      },
    );
  };

  return (
    <View className="gap-3">
      {lastAssistant === undefined ? (
        <Text textRole="footnote" className="text-foreground-muted">
          Loading…
        </Text>
      ) : (
        <View className="rounded-2xl bg-grouped-card p-3.5">
          <ScrollView
            ref={answer}
            nestedScrollEnabled
            style={{ maxHeight: ANSWER_MAX_HEIGHT }}
            onScrollBeginDrag={() => {
              reading.current = true;
            }}
            onContentSizeChange={() => {
              if (!reading.current) answer.current?.scrollToEnd({ animated: false });
            }}
          >
            <ThreadMarkdown thread={thread} markdown={lastAssistant} />
          </ScrollView>
        </View>
      )}
      {needsComposer ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {draft.freshContext === true
            ? "The next message starts a fresh session. Open the thread to write it."
            : "Your draft has attachments. Open the thread to send it."}
        </Text>
      ) : (
        <View
          onLayout={({ nativeEvent }) => {
            const grown = nativeEvent.layout.height - replyHeight.current;
            replyHeight.current = nativeEvent.layout.height;
            if (input.current?.isFocused() === true) onGrow(grown);
          }}
        >
          <ComposerSuggestionBar
            draft={draft.text}
            suggestion={suggestions.suggestion}
            hasNextWord={suggestions.nextWord !== null}
            pending={suggestions.pending}
            notice={suggestions.notice}
            alternativeIndex={suggestions.alternativeIndex}
            alternativeCount={suggestions.alternativeCount}
            quickReplyScopeKey={suggestions.quickReplyScopeKey}
            quickReplyHeadline={suggestions.quickReplyHeadline}
            quickReplies={suggestions.quickReplies}
            quickRepliesLoading={suggestions.quickRepliesLoading}
            canSendQuickReply={canOperate}
            onFillQuickReply={(text) => {
              setText(text);
              input.current?.focus();
            }}
            onSendQuickReply={send}
            onAcceptAll={() => accept(suggestions.acceptAll())}
            onAcceptNextWord={() => accept(suggestions.acceptNextWord())}
            onCycle={suggestions.cycle}
            onRefresh={suggestions.refresh}
            onDismiss={suggestions.dismiss}
          />
          <NeedsYouReplyField
            inputRef={input}
            draftKey={threadKey}
            text={draft.text}
            disabled={!canOperate}
            canSend={canOperate && !command && draft.text.trim().length > 0}
            onSend={() => send(draft.text.trim())}
          />
        </View>
      )}
      {command ? (
        <Text textRole="footnote" className="text-foreground-muted">
          Open the thread to run this command.
        </Text>
      ) : null}
      <View className="flex-row flex-wrap justify-between gap-2 pt-1">
        <Button
          tone="text"
          label="Mark as read"
          onPress={() => {
            const visitedAt = thread.latestRun?.completedAt;
            if (visitedAt) void visit({ environmentId, input: { threadId, visitedAt } });
          }}
        />
        <Button label="Open thread" onPress={openThread} />
      </View>
    </View>
  );
}
