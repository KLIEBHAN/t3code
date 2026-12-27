/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { latestExchange, turnItemMessages } from "@t3tools/client-runtime/state/draft-completion";
import { waitingSince } from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type ComponentRef, useEffect, useEffectEvent, useRef, useState } from "react";
import { Keyboard, Platform, ScrollView, View } from "react-native";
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
import { NeedsYouRowHeader, ThreadMarkdown } from "./NeedsYouRow";
import { useThreadSuggestions } from "./useThreadSuggestions";
import { WaitingThreadRow } from "./WaitingThreadRow";

const ANSWER_MAX_HEIGHT = 280;
/** The send button under an answer field, with the gaps around it. */
const SEND_BUTTON_SPACE = 72;
const ignore = () => {};

/**
 * Fork: the open questions and approvals of all threads, answered here one after the other, and
 * below them the threads that finished since the user last looked.
 */
export function NeedsYouSheet() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const waiting = useAtomValue(threadsNeedingYouAtom);
  const finished = useAtomValue(finishedUnreadThreadsAtom);
  // Null once the user closed the open one. An answered request leaves the list, so the longest
  // wait opens next. The key holds the time, or a thread that asks again would take the place of
  // the one being read.
  const [chosen, setChosen] = useState<string | null>();
  const waitingKeys = waiting.map(
    (thread) => `${scopedThreadKey(thread.environmentId, thread.id)}@${waitingSince(thread)}`,
  );
  const openKey =
    chosen === null || (chosen !== undefined && waitingKeys.includes(chosen))
      ? chosen
      : waitingKeys[0];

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
          // As in SheetFormScrollView: "handled" loses taps in an iOS sheet while the keyboard is up.
          keyboardShouldPersistTaps={Platform.OS === "ios" ? "always" : "handled"}
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "none"}
          scrollEventThrottle={16}
          onScroll={({ nativeEvent }) => {
            scrollOffset.current = nativeEvent.contentOffset.y;
          }}
          contentContainerStyle={{
            gap: 24,
            paddingHorizontal: 16,
            paddingTop: 8,
            paddingBottom: Math.max(insets.bottom, 18) + 18,
          }}
        >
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
                  <WaitingThreadRow
                    key={key}
                    thread={thread}
                    open={key === openKey}
                    onToggle={() => setChosen(key === openKey ? null : key)}
                    // A thread that has waited longer can still turn up, and must not close this one.
                    onUse={() => setChosen(key)}
                    onGrow={(height) => scrollBy(height, false)}
                  />
                );
              })}
            </ListSection>
          )}
          {finished.length === 0 ? null : (
            <ListSection separated title={`Finished (${finished.length})`}>
              {finished.map((thread) => (
                <FinishedThreadRow
                  key={scopedThreadKey(thread.environmentId, thread.id)}
                  thread={thread}
                />
              ))}
            </ListSection>
          )}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}

/** Starts closed, also when its thread finishes again: only an opened row asks the model. */
function FinishedThreadRow({ thread }: { thread: EnvironmentThreadShell }) {
  const [open, setOpen] = useState(false);
  const threadKey = scopedThreadKey(thread.environmentId, thread.id);
  const sendError = useAtomValue(threadComposerErrorsAtom, (errors) => errors[threadKey]?.message);
  return (
    <View>
      <NeedsYouRowHeader
        thread={thread}
        since={thread.latestRun?.completedAt}
        open={open}
        onToggle={() => setOpen(!open)}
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
      {open ? <FinishedAnswer thread={thread} /> : null}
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
