/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { latestExchange, turnItemMessages } from "@t3tools/client-runtime/state/draft-completion";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type ComponentRef, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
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
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useProject } from "../../state/entities";
import { finishedUnreadThreadsAtom } from "../../state/finished-threads";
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
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ComposerSuggestionBar } from "./ComposerSuggestionBar";
import { useThreadSuggestions } from "./useThreadSuggestions";

const ANSWER_MAX_HEIGHT = 280;
const ignore = () => {};

/** Fork: the unread finished threads in one place, to read how each ended and reply there. */
export function FinishedThreadsSheet() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const threads = useAtomValue(finishedUnreadThreadsAtom);
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title="Finished" onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScreenScrollView
          style={{ flex: 1 }}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 8,
            paddingBottom: Math.max(insets.bottom, 18) + 18,
          }}
        >
          {threads.length === 0 ? (
            <EmptyState
              variant="plain"
              title="Nothing new"
              detail="When a thread finishes, it shows here until you read it."
            />
          ) : (
            <ListSection separated>
              {threads.map((thread) => (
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
  const { environmentId, projectId, title } = thread;
  const project = useProject({ environmentId, projectId });
  const completedAt = thread.latestRun?.completedAt;
  const threadKey = scopedThreadKey(environmentId, thread.id);
  const sendError = useAtomValue(threadComposerErrorsAtom, (errors) => errors[threadKey]?.message);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-[60px] flex-row items-center gap-3 px-4 py-2.5 active:bg-subtle"
      >
        <View className="min-w-0 flex-1 gap-0.5">
          <Text
            textRole="body"
            numberOfLines={open ? undefined : 1}
            className="font-t3-medium text-foreground"
          >
            {title}
          </Text>
          <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
            {project ? `${project.title} · ` : null}
            {completedAt ? <RelativeTime timestamp={completedAt} /> : null}
          </Text>
        </View>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      </Pressable>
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
  const openPullRequest = useOpenPullRequest({ context: thread });
  const visit = useAtomCommand(threadEnvironment.visit, "mark thread as read");
  const styles = useMarkdownPreviewStyles();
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
  const openLink = (href: string) => {
    // A file opens in its thread, which knows the folder.
    if (resolveMarkdownLinkPresentation(href).kind === "file") openThread();
    else void openPullRequest(href);
  };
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
          <SelectableMarkdownText
            markdown={lastAssistant}
            textStyle={styles.nativeTextStyle}
            onLinkPress={openLink}
          />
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
