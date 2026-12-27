/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { latestExchange, turnItemMessages } from "@t3tools/client-runtime/state/draft-completion";
import { advanceInboxOpenRow, type InboxOpenRow } from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type ComponentRef, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  Keyboard,
  type LayoutChangeEvent,
  Platform,
  ScrollView,
  View,
  type ViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { NativeLayoutObserver } from "../../native/NativeLayoutObserver";
import { finishedUnreadThreadsAtom, threadsNeedingYouAtom } from "../../state/needs-you";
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
  mergeComposerDraftContent,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ComposerSuggestionBar } from "./ComposerSuggestionBar";
import { NeedsYouRowHeader, SecondTapGuard, ThreadMarkdown } from "./NeedsYouRow";
import { useThreadSuggestions } from "./useThreadSuggestions";
import { WaitingThreadRow } from "./WaitingThreadRow";

const ANSWER_MAX_HEIGHT = 280;
/** The send button under an answer field, with the gaps around it. */
const SEND_BUTTON_SPACE = 72;
const LIST_PADDING_TOP = 8;
const ignore = () => {};

/**
 * Fork: the open questions and approvals of all threads, answered here one after the other, and
 * below them the threads that finished since the user last looked.
 */
export function NeedsYouSheet() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const paddingBottom = Math.max(insets.bottom, 18) + 18;
  const waiting = useAtomValue(threadsNeedingYouAtom);
  const finished = useAtomValue(finishedUnreadThreadsAtom);
  // The key names the request, or a thread that asks again would take the place of the one being
  // read.
  const waitingKeys = waiting.map(
    ({ environmentId, id, source, pendingUserInputAt }) =>
      `${scopedThreadKey(environmentId, id)}@${source.pendingRuntimeRequest?.id ?? pendingUserInputAt}`,
  );
  const finishedKeys = finished.map(({ environmentId, id }) => scopedThreadKey(environmentId, id));
  const keys = [...waitingKeys, ...finishedKeys];
  const [stored, setRow] = useState<InboxOpenRow>(() => ({
    keys,
    open: waitingKeys[0] ?? null,
    jumpedTo: null,
  }));
  const row = advanceInboxOpenRow(stored, keys);
  if (row !== stored) setRow(row);
  const toggle = (key: string) =>
    setRow({ ...row, open: key === row.open ? null : key, jumpedTo: null });

  const content = useRef<ViewInstance>(null);
  // The sheet's glass bar on iOS covers the top of the list; Android draws it above.
  const barHeight = useRef(0);
  const viewportHeight = useRef(0);
  // The row before it is gone and may have been scrolled, so the new one starts under the bar. It
  // runs again as the row's answer loads, until the user touches the list.
  const showRow = ({ currentTarget }: LayoutChangeEvent) => {
    const list = content.current;
    if (list === null) return;
    // React Native types it as a handle, but the new architecture passes the view.
    (currentTarget as unknown as ViewInstance).measureLayout(list, (_x, y) =>
      list.measure((_left, _top, _width, height) => {
        const end = LIST_PADDING_TOP + height + paddingBottom - viewportHeight.current;
        scroll.current?.scrollTo({
          y: Math.max(-barHeight.current, Math.min(y - barHeight.current, end)),
        });
      }),
    );
  };

  const scroll = useRef<ComponentRef<typeof ScreenScrollView>>(null);
  const scrollOffset = useRef(0);
  const scrollBy = (distance: number, animated: boolean) =>
    scroll.current?.scrollTo({ y: scrollOffset.current + distance, animated });
  const revealSend = useEffectEvent(() => scrollBy(SEND_BUTTON_SPACE, true));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the native keyboard, which covers the send button: the scroll view only brings the field itself into view
  useEffect(() => {
    // The event repeats when the open keyboard changes its height.
    let shown = false;
    const show = Keyboard.addListener("keyboardDidShow", () => {
      if (!shown) revealSend();
      shown = true;
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => {
      shown = false;
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title="Needs you" onClose={() => navigation.goBack()} />
      <ScreenContent avoidsKeyboard>
        <ScreenScrollView
          ref={scroll}
          style={{ flex: 1 }}
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          // Without it, a row scrolled to the top of the list ends up under the sheet's bar.
          scrollToOverflowEnabled
          onLayout={({ nativeEvent }) => {
            viewportHeight.current = nativeEvent.layout.height;
          }}
          onTouchStart={() => {
            if (row.jumpedTo !== null) setRow({ ...row, jumpedTo: null });
          }}
          // As in SheetFormScrollView: "handled" loses taps in an iOS sheet while the keyboard is up.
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
          <View ref={content} collapsable={false} className="gap-6">
            {waiting.length + finished.length === 0 ? (
              <EmptyState
                variant="plain"
                title="Nothing needs you"
                detail="When a thread asks a question, needs an approval or finishes, it shows here."
              />
            ) : null}
            {waiting.length === 0 ? null : (
              <ListSection separated title={`Waiting for you (${waiting.length})`}>
                {waiting.map((thread, index) => {
                  const key = waitingKeys[index]!;
                  return (
                    <View key={key} onLayout={key === row.jumpedTo ? showRow : undefined}>
                      <WaitingThreadRow
                        thread={thread}
                        open={key === row.open}
                        onToggle={() => toggle(key)}
                        onGrow={(height) => scrollBy(height, false)}
                      />
                    </View>
                  );
                })}
              </ListSection>
            )}
            {finished.length === 0 ? null : (
              <ListSection separated title={`Finished (${finished.length})`}>
                {finished.map((thread, index) => {
                  const key = finishedKeys[index]!;
                  return (
                    <View key={key} onLayout={key === row.jumpedTo ? showRow : undefined}>
                      <FinishedThreadRow
                        thread={thread}
                        open={key === row.open}
                        onToggle={() => toggle(key)}
                      />
                    </View>
                  );
                })}
              </ListSection>
            )}
          </View>
        </ScreenScrollView>
      </ScreenContent>
      <NativeLayoutObserver
        onChange={({ safeArea }) => {
          barHeight.current = safeArea.top;
        }}
      />
    </View>
  );
}

/** Only the open row asks the model for replies. */
function FinishedThreadRow({
  thread,
  open,
  onToggle,
}: {
  thread: EnvironmentThreadShell;
  open: boolean;
  onToggle: () => void;
}) {
  const threadKey = scopedThreadKey(thread.environmentId, thread.id);
  const sendError = useAtomValue(threadComposerErrorsAtom, (errors) => errors[threadKey]?.message);
  return (
    <View>
      <NeedsYouRowHeader
        thread={thread}
        since={thread.latestRun?.completedAt}
        open={open}
        onToggle={onToggle}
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
      {open ? (
        <SecondTapGuard>
          <FinishedAnswer thread={thread} />
        </SecondTapGuard>
      ) : null}
    </View>
  );
}

function FinishedAnswer({ thread }: { thread: EnvironmentThreadShell }) {
  const { environmentId, id: threadId } = thread;
  const threadKey = scopedThreadKey(environmentId, threadId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const selectDetail = useSelectWorkspaceDetail();
  const visit = useAtomCommand(threadEnvironment.visit, "mark thread as read");
  const items = useAtomValue(
    environmentThreadDetails.visibleTurnItemsAtom({ environmentId, threadId }),
  );
  const { lastAssistant } = latestExchange(turnItemMessages(items));
  const suggestions = useThreadSuggestions(thread, {
    draftKey: `finished:${threadKey}`,
    draft: "",
    // As in the composer: a fresh session cannot see what a reply refers to.
    enabled: useComposerDraftSettings(threadKey).freshContext !== true,
  });
  const answer = useRef<ComponentRef<typeof ScrollView>>(null);
  const reading = useRef(false);

  const openThread = () => selectDetail({ name: "Thread", params: { environmentId, threadId } });
  const send = (text: string) => {
    const { commandId, messageId, createdAt } = makeQueuedMessageMetadata();
    clearThreadComposerError(threadKey);
    // The queued message takes the thread off the list at once, so a failure is kept outside the row.
    enqueueThreadOutboxMessage({
      environmentId,
      threadId,
      messageId: MessageId.make(messageId),
      commandId: CommandId.make(commandId),
      text,
      attachments: [],
      createdAt,
    }).catch(() => setThreadComposerError(threadKey, "Couldn't save your reply. Try again."));
  };
  const edit = (text: string) => {
    mergeComposerDraftContent(threadKey, { text, attachments: [] }).catch(() =>
      setThreadComposerError(threadKey, "Couldn't save your draft."),
    );
    openThread();
  };

  return (
    <View className="gap-3 px-4 pb-4">
      {lastAssistant === undefined ? (
        <Text textRole="footnote" className="text-foreground-muted">
          Loading…
        </Text>
      ) : (
        <ScrollView
          ref={answer}
          nestedScrollEnabled
          style={{ maxHeight: ANSWER_MAX_HEIGHT }}
          onScrollBeginDrag={() => {
            reading.current = true;
          }}
          // A long answer opens at its end, where the agent says what it needs next.
          onContentSizeChange={() => {
            if (!reading.current) answer.current?.scrollToEnd({ animated: false });
          }}
        >
          <ThreadMarkdown thread={thread} markdown={lastAssistant} />
        </ScrollView>
      )}
      <ComposerSuggestionBar
        draft=""
        suggestion={null}
        hasNextWord={false}
        pending={false}
        alternativeIndex={null}
        alternativeCount={0}
        quickReplyScopeKey={suggestions.quickReplyScopeKey}
        quickReplyHeadline={suggestions.quickReplyHeadline}
        quickReplies={suggestions.quickReplies}
        quickRepliesLoading={suggestions.quickRepliesLoading}
        canSendQuickReply={canOperate}
        onFillQuickReply={edit}
        onSendQuickReply={send}
        onAcceptAll={ignore}
        onAcceptNextWord={ignore}
        onCycle={ignore}
        onRefresh={suggestions.refresh}
        onDismiss={suggestions.dismiss}
      />
      <View className="flex-row justify-end gap-2">
        <Button
          size="compact"
          tone="text"
          label="Mark as read"
          onPress={() => {
            const visitedAt = thread.latestRun?.completedAt;
            if (visitedAt) void visit({ environmentId, input: { threadId, visitedAt } });
          }}
        />
        <Button size="compact" label="Open thread" onPress={openThread} />
      </View>
    </View>
  );
}
