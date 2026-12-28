// Fork: what the inbox's waiting, finished, and work rows share.
/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { useNavigation } from "@react-navigation/native";
import { inboxModelName } from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import {
  findAppBarMenuItem,
  menuActionsFromAppBarItems,
} from "../../components/ui/menuActionItems";
import { cn } from "../../lib/cn";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { useReduceMotionEnabled } from "../../lib/appState";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useProject } from "../../state/entities";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import type { useThreadListActions } from "../home/useThreadListActions";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useThreadTriageMenu } from "./ThreadHeader";
import { SECOND_TAP_MS } from "./useQuestionOptionPress";

export type InboxActions = ReturnType<typeof useThreadListActions>;
export type NeedsYouDotTone = "warning" | "danger" | "info" | "success" | "muted";

const REVEAL = FadeIn.duration(170).reduceMotion(ReduceMotion.System);

function dotClassName(tone: NeedsYouDotTone): string {
  switch (tone) {
    case "warning":
      return "bg-warning-foreground";
    case "danger":
      return "bg-danger";
    case "info":
      return "bg-primary";
    case "success":
      return "bg-emerald-500";
    case "muted":
      return "bg-foreground-muted/45";
  }
}

export function NeedsYouTriageMenuButton(props: {
  readonly thread: EnvironmentThreadShell;
  readonly actions: InboxActions;
}) {
  const { environmentId, id: threadId, title } = props.thread;
  const navigation = useNavigation();
  const { titleMenu, customSnooze } = useThreadTriageMenu(
    environmentId,
    props.thread,
    props.actions,
    "inbox",
  );
  const items = [
    {
      id: "inspect",
      title: "Open in popup",
      icon: "arrow.up.left.and.arrow.down.right",
      onPress: () =>
        navigation.navigate("ThreadInspectorFullscreen", {
          environmentId,
          threadId,
          fromInbox: true,
        }),
    },
    ...titleMenu,
  ];
  return (
    <>
      <Menu
        accessibilityLabel={`Actions for ${title}`}
        accessibilityRole="button"
        actions={menuActionsFromAppBarItems(items)}
        onPressAction={({ nativeEvent }) => {
          const action = findAppBarMenuItem(items, nativeEvent.event);
          if (action && !action.disabled) action.onPress();
        }}
      >
        <View className="size-[48px] items-center justify-center">
          <SymbolView name="ellipsis" size={18} tintColorClassName="accent-foreground" />
        </View>
      </Menu>
      {customSnooze}
    </>
  );
}

export function NeedsYouRowHeader(props: {
  readonly thread: EnvironmentThreadShell;
  readonly actions: InboxActions;
  readonly since: string | null | undefined;
  /** What the thread waits for, ahead of its project. */
  readonly status?: ReactNode;
  readonly dotTone?: NeedsYouDotTone;
  readonly open?: boolean;
  readonly onToggle: () => void;
}) {
  const { environmentId, projectId, title } = props.thread;
  const reduceMotion = useReduceMotionEnabled();
  const project = useProject({ environmentId, projectId });
  const { serverConfig } = useThreadTriageMenu(environmentId, props.thread, props.actions, "inbox");
  const model = inboxModelName(props.thread, serverConfig?.providers);
  const heading = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={props.open === undefined ? undefined : { expanded: props.open }}
      onPress={props.onToggle}
      className="min-h-[60px] min-w-0 flex-1 flex-row items-center gap-3 py-2.5 pl-4 active:bg-subtle"
    >
      {props.dotTone ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className={cn("size-2 shrink-0 rounded-full", dotClassName(props.dotTone))}
        />
      ) : null}
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          textRole="body"
          numberOfLines={props.open ? undefined : 1}
          className="font-t3-medium text-foreground"
        >
          {title}
        </Text>
        <Text textRole="footnote" numberOfLines={2} className="text-foreground-muted">
          {props.status}
          {project ? `${project.title} · ` : null}
          {model}
          {props.since ? " · " : null}
          {props.since ? <RelativeTime timestamp={props.since} /> : null}
        </Text>
      </View>
      {props.open === undefined ? (
        <SymbolView name="chevron.right" size={14} tintColorClassName="accent-chevron" />
      ) : (
        <Animated.View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            transform: [{ rotate: props.open ? "180deg" : "0deg" }],
            transitionProperty: "transform",
            transitionDuration: reduceMotion ? 0 : 180,
            transitionTimingFunction: "ease-out",
          }}
        >
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        </Animated.View>
      )}
    </Pressable>
  );
  return (
    <View className="flex-row items-center pr-1">
      {heading}
      <NeedsYouTriageMenuButton thread={props.thread} actions={props.actions} />
    </View>
  );
}

/** An agent's text outside its thread. */
export function ThreadMarkdown({
  thread,
  markdown,
}: {
  thread: EnvironmentThreadShell;
  markdown: string;
}) {
  const { environmentId, id: threadId } = thread;
  const styles = useMarkdownPreviewStyles();
  const selectDetail = useSelectWorkspaceDetail();
  const openPullRequest = useOpenPullRequest({ context: thread });
  return (
    <SelectableMarkdownText
      markdown={markdown}
      textStyle={styles.nativeTextStyle}
      preserveSoftBreaks
      onLinkPress={(href) => {
        // A file opens in its thread, which knows the folder.
        if (resolveMarkdownLinkPresentation(href).kind === "file") {
          selectDetail({ name: "Thread", params: { environmentId, threadId } });
        } else {
          void openPullRequest(href);
        }
      }}
    />
  );
}

/**
 * Takes the place of what the user just dealt with, so a second tap meant for that must not
 * approve, send or dismiss this.
 */
export function SecondTapGuard({ children }: { children: ReactNode }) {
  const [shownAt] = useState(Date.now);
  const reduceMotion = useReduceMotionEnabled();
  return (
    <Animated.View
      entering={reduceMotion ? undefined : REVEAL}
      className="gap-3"
      onStartShouldSetResponderCapture={() => Date.now() - shownAt < SECOND_TAP_MS}
    >
      {children}
    </Animated.View>
  );
}
