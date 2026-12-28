/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { useServerConfigs } from "../../state/entities";
import { inboxWorkAtom } from "../../state/needs-you";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { type InboxActions, NeedsYouRowHeader } from "./NeedsYouRow";

export function InboxWork({
  actions,
  onDecision,
}: {
  actions: InboxActions;
  onDecision: (thread: EnvironmentThreadShell) => void;
}) {
  const groups = useAtomValue(inboxWorkAtom);
  const configs = useServerConfigs();
  const openThread = useSelectWorkspaceDetail();
  const openPr = useNavigateToPullRequest();
  if (!groups.length)
    return (
      <EmptyState
        variant="plain"
        title="No active work"
        detail="Questions, failed runs, running agents and open pull requests appear here."
      />
    );
  return groups.map(({ title, items }) => (
    <ListSection key={title} separated title={`${title} (${items.length})`}>
      {items.map(({ thread, status, inInbox, links }) => {
        const { environmentId, id: threadId } = thread;
        const host = configs.size > 1 ? configs.get(environmentId)?.environment.label : undefined;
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
                    {status}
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
  ));
}
