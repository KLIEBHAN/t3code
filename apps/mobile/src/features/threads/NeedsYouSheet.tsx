/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { latestExchange, turnItemMessages } from "@t3tools/client-runtime/state/draft-completion";
import {
  anchorInboxRow,
  inboxRows,
  inboxSections,
  type InboxSection,
  NO_OPEN_ROW,
  replyIsComposerCommand,
} from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  type ComponentRef,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  Keyboard,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  type TextInputInstance,
  View,
  type ViewInstance,
} from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { InboxUpdates } from "./InboxUpdates";
import { InboxWork } from "./InboxWork";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useReduceMotionEnabled } from "../../lib/appState";
import { cn } from "../../lib/cn";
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
import { NeedsYouReplyField } from "./NeedsYouReplyField";
import {
  type InboxActions,
  NeedsYouRowHeader,
  SecondTapGuard,
  ThreadMarkdown,
} from "./NeedsYouRow";
import { useThreadSuggestions } from "./useThreadSuggestions";
import { WaitingThreadRow } from "./WaitingThreadRow";
import { THREAD_LIST_ROW_LAYOUT } from "./threadListAnimations";

const ANSWER_MAX_HEIGHT = 280;
/** The send button under an answer field, with the gaps around it. */
const SEND_BUTTON_SPACE = 72;
const LIST_PADDING_TOP = 8;
const ENTER = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const EXIT = FadeOut.duration(100).reduceMotion(ReduceMotion.System);

/**
 * Fork: the open questions and approvals of all threads, answered here one after the other, and
 * below them the threads that finished since the user last looked.
 */
export function NeedsYouSheet() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const paddingBottom = Math.max(insets.bottom, 18) + 18;
  const reduceMotion = useReduceMotionEnabled();
  const actions = useThreadListActions();
  const notice = useThreadUndoNotice();
  const [section, setSection] = useState<InboxSection>("Inbox");
  const [stored, setRow] = useState(NO_OPEN_ROW);
  const { row, waiting, finished, shortcuts, select, reveal } = inboxRows(
    stored,
    useAtomValue(threadsNeedingYouAtom),
    useAtomValue(finishedUnreadThreadsAtom),
    "mobile",
    useAtomValue(threadComposerErrorsAtom),
  );
  if (row !== stored) setRow(row);
  const manual = useRef<string | null>(null);
  const toggle = (key: string) => {
    const open = key === row.open ? null : key;
    manual.current = open;
    setRow(select(open, true));
  };
  const scroll = useRef<ComponentRef<typeof ScreenScrollView>>(null);
  const scrollOffset = useRef(0);
  const content = useRef<ViewInstance>(null);
  const [anchor, setAnchor] = useState<{
    key: string;
    card: ViewInstance;
    measure: ReturnType<typeof anchorInboxRow>;
  }>();
  const [spacing, setSpacing] = useState<{ paddingTop: number; paddingBottom: number }>();
  if (anchor && anchor.key !== row.open) {
    setAnchor(undefined);
    setSpacing(undefined);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the native editor at its measured position as other rows disappear
  useLayoutEffect(() => {
    if (anchor && content.current && row.keys.includes(anchor.key)) {
      setSpacing(anchor.measure(content.current));
    }
  }, [anchor, row.keys]);
  const rowMotion =
    reduceMotion || anchor
      ? {}
      : {
          layout: THREAD_LIST_ROW_LAYOUT,
          entering: ENTER,
          exiting: EXIT,
        };

  // The sheet's glass bar on iOS covers the top of the list; Android draws it above.
  const barHeight = useRef(0);
  const viewportHeight = useRef(0);
  // An automatic successor starts under the bar. For a tap, reveal only the clipped
  // part of the row. A long answer still starts at the top.
  const showRow = ({ currentTarget }: LayoutChangeEvent) => {
    const list = content.current;
    if (list === null || viewportHeight.current === 0) return;
    // React Native types it as a handle, but the new architecture passes the view.
    const card = (currentTarget as unknown as ViewInstance).getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    const top = card.top - bounds.top - barHeight.current;
    const end = LIST_PADDING_TOP + bounds.height + paddingBottom - viewportHeight.current;
    const bottom =
      LIST_PADDING_TOP + card.bottom - bounds.top + paddingBottom - viewportHeight.current;
    const target = manual.current === row.open ? Math.max(scrollOffset.current, bottom) : top;
    scroll.current?.scrollTo({
      y: Math.max(-barHeight.current, Math.min(top, target, end)),
      animated: !reduceMotion,
    });
  };

  const scrollBy = (distance: number, animated: boolean) =>
    scroll.current?.scrollTo({ y: scrollOffset.current + distance, animated });
  const renderRow = ({ key, thread, waiting: pending }: (typeof waiting)[number]) => {
    const Row = pending ? WaitingThreadRow : FinishedThreadRow;
    return (
      <Animated.View
        key={key}
        {...rowMotion}
        className="overflow-hidden"
        // Keep listening while closed. Fabric can otherwise skip a second expansion to the same height.
        onLayout={(event) => {
          if (!anchor && key === row.jumpedTo) showRow(event);
        }}
        onFocusCapture={(event) => {
          if (content.current && key === row.open) {
            const card = event.currentTarget as unknown as ViewInstance;
            setAnchor({ key, card, measure: anchorInboxRow(content.current, card) });
          }
        }}
        onBlurCapture={() => {
          setAnchor(undefined);
          setSpacing(undefined);
        }}
      >
        <Row
          thread={thread}
          actions={actions}
          open={key === row.open}
          onToggle={() => toggle(key)}
          onGrow={(height) => scrollBy(height, false)}
        />
      </Animated.View>
    );
  };
  const revealSend = useEffectEvent((keyboardTop: number) => {
    if (!anchor || !navigation.isFocused()) return;
    const clipped = anchor.card.getBoundingClientRect().bottom - keyboardTop;
    if (clipped > 0) scrollBy(Math.min(clipped, SEND_BUTTON_SPACE), !reduceMotion);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native insets reveal the input, but may leave the send button behind the keyboard
  useEffect(() => {
    // The keyboard can report another show event when its suggestion bar changes height.
    let shown = false;
    const show = Keyboard.addListener("keyboardDidShow", (event) => {
      if (!shown) revealSend(event.endCoordinates.screenY);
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
  const editing =
    anchor &&
    (waiting.find((entry) => entry.key === anchor.key) ??
      finished.find((entry) => entry.key === anchor.key));
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={editing?.thread.title ?? "Needs you"}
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
          key={section}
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
            manual.current = null;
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
            // UIKit clamps the keyboard's scroll offset if the list shrinks below the viewport.
            minHeight: anchor ? "100%" : undefined,
            paddingHorizontal: 16,
            paddingTop: LIST_PADDING_TOP + (spacing?.paddingTop ?? 0),
            paddingBottom: paddingBottom + (spacing?.paddingBottom ?? 0),
          }}
        >
          <View ref={content} collapsable={false} className="gap-6">
            <View className="flex-row rounded-full bg-subtle-strong p-1">
              {inboxSections.map(({ value, label }) => (
                <Pressable
                  key={value}
                  accessibilityRole={Platform.OS === "ios" ? "button" : "tab"}
                  accessibilityLabel={label}
                  accessibilityState={{ selected: section === value }}
                  className={cn(
                    "min-h-[48px] flex-1 items-center justify-center rounded-full active:opacity-60",
                    section === value && "bg-primary",
                  )}
                  onPress={() => {
                    if (value === section) return;
                    Keyboard.dismiss();
                    setAnchor(undefined);
                    setSpacing(undefined);
                    setSection(value);
                  }}
                >
                  <Text
                    textRole="footnote"
                    className={
                      section === value
                        ? "font-t3-medium text-primary-foreground"
                        : "text-foreground"
                    }
                  >
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {section === "Updates" ? (
              <InboxUpdates />
            ) : section === "Work" ? (
              <InboxWork
                actions={actions}
                onDecision={(thread) => {
                  manual.current = null;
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
                    {waiting.map(renderRow)}
                  </ListSection>
                )}
                {finished.length === 0 ? null : (
                  <Animated.View layout={rowMotion.layout} className="overflow-hidden">
                    <ListSection separated title={`Finished (${finished.length})`}>
                      {finished.map(renderRow)}
                    </ListSection>
                  </Animated.View>
                )}
              </>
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
  actions,
  open,
  onToggle,
  onGrow,
}: {
  thread: EnvironmentThreadShell;
  actions: InboxActions;
  open: boolean;
  onToggle: () => void;
  /** What stands above the focused field's lower edge grew by this much, or shrank. */
  onGrow: (height: number) => void;
}) {
  const threadKey = scopedThreadKey(thread.environmentId, thread.id);
  const sendError = useAtomValue(threadComposerErrorsAtom, (errors) => errors[threadKey]?.message);
  return (
    <View>
      <NeedsYouRowHeader
        thread={thread}
        actions={actions}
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
          <FinishedAnswer thread={thread} onGrow={onGrow} />
        </SecondTapGuard>
      ) : null}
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
  // The thread's composer uploads files, resolves context and starts a fresh session.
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
    // The queued message takes the thread off the list at once, so a failure is kept outside the row.
    const queued = enqueueThreadOutboxMessage({
      environmentId,
      threadId,
      messageId: MessageId.make(messageId),
      commandId: CommandId.make(commandId),
      text,
      attachments: [],
      // Picked in the composer for the next message, which this is.
      ...(draft.modelSelection ? { modelSelection: draft.modelSelection } : {}),
      ...(draft.runtimeMode ? { runtimeMode: draft.runtimeMode } : {}),
      createdAt,
    });
    clearComposerDraftContent(threadKey);
    queued.then(
      () => {
        // Otherwise a kill before the delayed save brings the sent draft back.
        flushComposerDrafts().catch((error) => {
          console.warn("[needs-you] failed to persist a sent draft", error);
        });
      },
      () => {
        // The text is back in memory even if it cannot be saved either.
        mergeComposerDraftContent(threadKey, { text, attachments: [] }).catch(() => {});
        setThreadComposerError(threadKey, "Couldn't save your reply. Try again.");
      },
    );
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
      {needsComposer ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {draft.freshContext === true
            ? "The next message starts a fresh session. Open the thread to write it."
            : "Your draft has attachments. Open the thread to send it."}
        </Text>
      ) : (
        <View
          // The field stays where it is above the keyboard while suggestions come and go.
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
      <View className="flex-row flex-wrap justify-end gap-2">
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
