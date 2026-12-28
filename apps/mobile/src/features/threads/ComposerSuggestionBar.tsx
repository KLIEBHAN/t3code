// Fork: touch-friendly prompt-suggestion and quick-reply bar rendered directly above the mobile composer.
import IconCornerDownRight from "@tabler/icons-react-native/IconCornerDownRight";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  type GestureResponderEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { withUniwind } from "uniwind";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { formatSuggestionPreview, type QuickReplyOption } from "./composerSuggestions";
import type { ComposerSuggestionNotice } from "./useComposerSuggestions";
import { SECOND_TAP_MS } from "./useQuestionOptionPress";

const BAR_ENTERING = FadeIn.duration(150).reduceMotion(ReduceMotion.System);
const BAR_EXITING = FadeOut.duration(110).reduceMotion(ReduceMotion.System);
const EMPTY_QUICK_REPLIES: ReadonlyArray<QuickReplyOption> = [];

// Upstream's Android symbol map (AppSymbol.android.tsx, not fork-owned) has no
// "arrow.turn.down.right", so Android draws Tabler's matching icon here directly.
const AndroidReplyArrowIcon = withUniwind(IconCornerDownRight);
const REPLY_ARROW_SYMBOL = {
  ios: "arrow.turn.down.right",
  // Unused: Android renders AndroidReplyArrowIcon instead of SymbolView.
  android: "keyboard_arrow_down",
} as const;

function ReplyArrowSymbol(props: { readonly size: number; readonly tintColorClassName: string }) {
  if (Platform.OS === "android") {
    return (
      <AndroidReplyArrowIcon
        colorClassName={props.tintColorClassName}
        size={props.size}
        strokeWidth={2}
      />
    );
  }
  return (
    <SymbolView
      name={REPLY_ARROW_SYMBOL}
      size={props.size}
      tintColorClassName={props.tintColorClassName}
      type="monochrome"
    />
  );
}

export interface ComposerSuggestionBarProps {
  readonly draft: string;
  readonly suggestion: string | null;
  readonly hasNextWord: boolean;
  readonly pending: boolean;
  readonly notice?: ComposerSuggestionNotice | null;
  readonly alternativeIndex: number | null;
  readonly alternativeCount: number;
  readonly quickReplyScopeKey?: string | null;
  readonly quickReplyHeadline?: string | null;
  readonly quickReplies?: ReadonlyArray<QuickReplyOption>;
  readonly quickRepliesLoading?: boolean;
  readonly canSendQuickReply?: boolean;
  readonly onPreviewQuickReply?: () => void;
  readonly onFillQuickReply?: (prompt: string) => void;
  readonly onSendQuickReply?: (prompt: string) => void;
  readonly onAcceptAll: () => void;
  readonly onAcceptNextWord: () => void;
  readonly onCycle: () => void;
  readonly onRefresh: () => void;
  readonly onDismiss: () => void;
}

/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
export function ComposerSuggestionBar(props: ComposerSuggestionBarProps) {
  const [selection, setSelection] = useState<{
    readonly scopeKey: string | null;
    readonly optionId: string;
  } | null>(null);

  const quickReplies = props.quickReplies ?? EMPTY_QUICK_REPLIES;
  const quickRepliesLoading = props.quickRepliesLoading === true;
  const quickReplyScopeKey = props.quickReplyScopeKey ?? null;
  const showQuickReplies =
    props.draft.trim().length === 0 && (quickReplies.length > 0 || quickRepliesLoading);
  const canSend = props.canSendQuickReply !== false && props.onSendQuickReply !== undefined;
  const pendingTap = useRef<{
    scopeKey: string | null;
    option: QuickReplyOption;
    timestamp: number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const cancelTap = useCallback(() => {
    if (pendingTap.current) clearTimeout(pendingTap.current.timer);
    pendingTap.current = null;
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the preview timer when the reply target or send guard changes
  useLayoutEffect(() => {
    if (!showQuickReplies || quickRepliesLoading || !canSend) return;
    return () => {
      if (pendingTap.current?.scopeKey === quickReplyScopeKey) cancelTap();
    };
  }, [quickReplyScopeKey, showQuickReplies, quickRepliesLoading, canSend, cancelTap]);

  const selectedOption =
    showQuickReplies && selection !== null && selection.scopeKey === quickReplyScopeKey
      ? (quickReplies.find((option) => option.id === selection.optionId) ?? null)
      : null;

  const preview = showQuickReplies ? null : formatSuggestionPreview(props.draft, props.suggestion);
  const notice =
    !showQuickReplies && preview === null && !props.pending ? (props.notice ?? null) : null;
  const statusCopy = props.pending
    ? "Loading suggestions…"
    : notice === "error"
      ? "Couldn't load suggestions"
      : "No suggestions";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- announces transient manual feedback to VoiceOver through AccessibilityInfo
  useEffect(() => {
    if (Platform.OS === "ios" && notice !== null) {
      AccessibilityInfo.announceForAccessibility(statusCopy);
    }
  }, [notice, statusCopy]);

  if (!showQuickReplies && preview === null && !props.pending && notice === null) return null;

  const wrapSurface = (content: React.ReactNode) => (
    <Animated.View entering={BAR_ENTERING} exiting={BAR_EXITING} className="mb-1.5">
      {Platform.OS === "ios" ? (
        <GlassSurface style={{ borderRadius: 18 }}>{content}</GlassSurface>
      ) : (
        <View className="overflow-hidden rounded-2xl border border-border bg-card">{content}</View>
      )}
    </Animated.View>
  );

  // Match platform minimum touch targets (44pt iOS, 48dp Android) inside the pressable itself so parent bounds never clip hit areas.
  const touchTargetHeightClass = Platform.OS === "android" ? "min-h-[48px]" : "min-h-[44px]";
  const iconButtonSizeClass = Platform.OS === "android" ? "size-[48px]" : "size-[44px]";
  const minIconButtonSizeClass =
    Platform.OS === "android" ? "min-h-[48px] min-w-[48px]" : "min-h-[44px] min-w-[44px]";

  if (showQuickReplies) {
    const showLoadingTitle = quickRepliesLoading && quickReplies.length === 0;
    const hasHeadline = !showLoadingTitle && props.quickReplyHeadline != null;
    const headerTitle = showLoadingTitle
      ? "Loading replies…"
      : (props.quickReplyHeadline ?? "Suggested replies");

    return wrapSurface(
      <View>
        <View
          className={cn(touchTargetHeightClass, "flex-row items-center gap-1 pl-[10px] pr-0.5")}
        >
          <View className="size-6 shrink-0 items-center justify-center">
            <SymbolView
              name="plus.bubble"
              size={14}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </View>
          <Text
            accessibilityLiveRegion={quickRepliesLoading ? "polite" : undefined}
            numberOfLines={1}
            ellipsizeMode="tail"
            className={cn(
              "min-w-0 flex-1 text-2xs font-t3-medium",
              hasHeadline ? "text-foreground" : "text-foreground-muted",
            )}
          >
            {headerTitle}
          </Text>
          <View className="shrink-0 flex-row items-center">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Refresh replies"
              disabled={quickRepliesLoading}
              onPress={() => {
                void Haptics.selectionAsync();
                cancelTap();
                setSelection(null);
                props.onRefresh();
              }}
              className={cn(
                iconButtonSizeClass,
                "items-center justify-center rounded-full active:bg-subtle active:opacity-70",
              )}
              style={{ opacity: quickRepliesLoading ? 0.45 : 1 }}
            >
              <SymbolView
                name="arrow.clockwise"
                size={13}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Dismiss replies"
              onPress={() => {
                void Haptics.selectionAsync();
                cancelTap();
                setSelection(null);
                props.onDismiss();
              }}
              className={cn(
                iconButtonSizeClass,
                "items-center justify-center rounded-full active:bg-subtle active:opacity-70",
              )}
            >
              <SymbolView
                name="xmark"
                size={13}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </Pressable>
          </View>
        </View>

        {quickReplies.length > 0 ? (
          <View testID="quick-reply-list" className="px-[5px] pb-[5px]">
            {quickReplies.map((option, index) => {
              const isSelected = selectedOption?.id === option.id;
              const prevSelected = index > 0 && quickReplies[index - 1]?.id === selectedOption?.id;
              const showDivider = index > 0 && !isSelected && !prevSelected;

              const send = () => {
                cancelTap();
                if (!canSend) return;
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setSelection(null);
                props.onSendQuickReply?.(option.prompt);
              };

              const togglePreview = () => {
                if (!isSelected) props.onPreviewQuickReply?.();
                setSelection(
                  isSelected ? null : { scopeKey: quickReplyScopeKey, optionId: option.id },
                );
              };

              const handlePress = ({ nativeEvent: { timestamp } }: GestureResponderEvent) => {
                const first = pendingTap.current;
                cancelTap();
                if (
                  first?.scopeKey === quickReplyScopeKey &&
                  first.option.id === option.id &&
                  first.option.prompt === option.prompt &&
                  timestamp > first.timestamp &&
                  timestamp - first.timestamp <= SECOND_TAP_MS
                ) {
                  send();
                  return;
                }
                void Haptics.selectionAsync();
                if (!canSend || quickRepliesLoading || !Number.isFinite(timestamp)) {
                  togglePreview();
                  return;
                }
                // Expanding the bottom-anchored bar would move a different control under the finger.
                pendingTap.current = {
                  scopeKey: quickReplyScopeKey,
                  option,
                  timestamp,
                  timer: setTimeout(() => {
                    pendingTap.current = null;
                    togglePreview();
                  }, SECOND_TAP_MS),
                };
              };

              const handleLongPress = () => {
                cancelTap();
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setSelection(null);
                props.onFillQuickReply?.(option.prompt);
              };

              const accessibilityLabel = option.recommended
                ? `${option.prompt}, recommended`
                : option.prompt;

              return (
                <View key={option.id}>
                  {showDivider ? (
                    <View
                      pointerEvents="none"
                      className="ml-[33px] mr-2.5 bg-foreground/10"
                      style={{ height: StyleSheet.hairlineWidth }}
                    />
                  ) : null}
                  <View
                    testID={isSelected ? "quick-reply-expanded-item" : undefined}
                    className={cn("rounded-[13px]", isSelected && "bg-primary/10")}
                    style={{ opacity: quickRepliesLoading ? 0.55 : 1 }}
                  >
                    {isSelected ? (
                      <>
                        <ScrollView
                          nestedScrollEnabled
                          keyboardShouldPersistTaps="always"
                          bounces={false}
                          style={{ maxHeight: 120 }}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={accessibilityLabel}
                            accessibilityHint="Tap to hide preview, long press to edit in composer"
                            accessibilityState={{ expanded: true, selected: true }}
                            onPress={handlePress}
                            onLongPress={handleLongPress}
                            className={cn(
                              touchTargetHeightClass,
                              "w-full flex-row items-start gap-1 pl-[5px] pr-2 pt-3 pb-1 active:opacity-75",
                            )}
                          >
                            <View className="size-6 shrink-0 items-center justify-center">
                              <ReplyArrowSymbol
                                size={13}
                                tintColorClassName="accent-primary-text"
                              />
                            </View>
                            <Text className="min-w-0 flex-1 pt-[2px] text-xs leading-[18px] text-foreground">
                              {option.prompt}
                            </Text>
                            <View className="h-6 w-5 shrink-0 items-center justify-center">
                              <SymbolView
                                name="chevron.up"
                                size={11}
                                tintColorClassName="accent-primary-text"
                                type="monochrome"
                              />
                            </View>
                          </Pressable>
                        </ScrollView>
                        <View className="flex-row items-center justify-between gap-2 pl-[33px] pr-2.5 pb-1">
                          {option.recommended ? (
                            <View className="shrink-0 rounded-[5px] bg-primary/15 px-1.5 py-[2px]">
                              <Text className="text-[10px] leading-[13px] font-t3-medium text-primary-text">
                                Recommended
                              </Text>
                            </View>
                          ) : (
                            <View />
                          )}
                          <View className="flex-row items-center gap-1.5">
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel="Edit reply in composer"
                              onPress={() => {
                                void Haptics.selectionAsync();
                                cancelTap();
                                setSelection(null);
                                props.onFillQuickReply?.(option.prompt);
                              }}
                              className={cn(
                                touchTargetHeightClass,
                                "justify-center active:opacity-70",
                              )}
                            >
                              <View className="min-h-[34px] flex-row items-center gap-1 rounded-[9px] border border-foreground/12 bg-subtle px-2.5 py-1.5">
                                <SymbolView
                                  name="pencil"
                                  size={12}
                                  tintColorClassName="accent-icon"
                                  type="monochrome"
                                />
                                <Text className="text-xs font-t3-medium text-foreground">Edit</Text>
                              </View>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel="Send reply"
                              disabled={!canSend}
                              onPress={send}
                              className={cn(
                                touchTargetHeightClass,
                                "justify-center active:opacity-80",
                              )}
                              style={{ opacity: canSend ? 1 : 0.45 }}
                            >
                              <View className="min-h-[34px] flex-row items-center gap-1 rounded-[9px] bg-primary px-3 py-1.5">
                                <SymbolView
                                  name="arrow.up"
                                  size={12}
                                  weight="semibold"
                                  tintColorClassName="accent-primary-foreground"
                                  type="monochrome"
                                />
                                <Text className="text-xs font-t3-medium text-primary-foreground">
                                  Send
                                </Text>
                              </View>
                            </Pressable>
                          </View>
                        </View>
                      </>
                    ) : (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={accessibilityLabel}
                        accessibilityHint="Tap to preview, long press to edit in composer"
                        accessibilityState={{ expanded: false, selected: false }}
                        onPress={handlePress}
                        onLongPress={handleLongPress}
                        className={cn(
                          touchTargetHeightClass,
                          "w-full flex-row items-center gap-1 rounded-[13px] pl-[5px] pr-2 py-2 active:bg-foreground/5 active:opacity-80",
                        )}
                      >
                        <View className="size-6 shrink-0 items-center justify-center">
                          <ReplyArrowSymbol
                            size={13}
                            tintColorClassName={
                              option.recommended ? "accent-primary-text" : "accent-icon-subtle"
                            }
                          />
                        </View>
                        <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                          <Text
                            numberOfLines={1}
                            ellipsizeMode="tail"
                            className={cn(
                              "min-w-0 shrink text-xs text-foreground",
                              option.recommended && "font-t3-medium",
                            )}
                          >
                            {option.label}
                          </Text>
                          {option.recommended ? (
                            <View className="shrink-0 rounded-[5px] bg-primary/15 px-1.5 py-[2px]">
                              <Text className="text-[10px] leading-[13px] font-t3-medium text-primary-text">
                                Recommended
                              </Text>
                            </View>
                          ) : null}
                        </View>
                        <View className="h-6 w-5 shrink-0 items-center justify-center">
                          <SymbolView
                            name="chevron.down"
                            size={11}
                            tintColorClassName="accent-icon-subtle"
                            type="monochrome"
                          />
                        </View>
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
        ) : null}
      </View>,
    );
  }

  const showWordAction = preview !== null && props.hasNextWord && !props.pending;
  const altLabel =
    props.alternativeIndex !== null && props.alternativeCount > 1 && !props.pending
      ? `${props.alternativeIndex + 1}/${props.alternativeCount}`
      : null;

  return wrapSurface(
    <View className={cn(touchTargetHeightClass, "flex-row items-center gap-1 pl-[10px] pr-0.5")}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={preview === null ? statusCopy : "Accept suggestion"}
        disabled={preview === null}
        onPress={() => {
          void Haptics.selectionAsync();
          props.onAcceptAll();
        }}
        className={cn(
          touchTargetHeightClass,
          "min-w-0 flex-1 flex-row items-center gap-1 py-2 pr-1 active:opacity-70",
        )}
      >
        <View className="size-6 shrink-0 items-center justify-center">
          {preview === null ? (
            <SymbolView
              name="plus.bubble"
              size={14}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          ) : (
            <ReplyArrowSymbol size={13} tintColorClassName="accent-primary-text" />
          )}
        </View>
        {preview === null ? (
          <Text
            accessibilityLiveRegion="polite"
            numberOfLines={1}
            ellipsizeMode="tail"
            className="min-w-0 flex-1 text-2xs font-t3-medium text-foreground-muted"
          >
            {statusCopy}
          </Text>
        ) : (
          <Text
            numberOfLines={2}
            ellipsizeMode="tail"
            className="min-w-0 flex-1 text-xs leading-[18px]"
          >
            {preview.prefix.length > 0 ? (
              <Text className="text-foreground-muted">{preview.prefix}</Text>
            ) : null}
            <Text className="font-t3-medium text-foreground">{preview.remainder}</Text>
            {props.pending ? <Text className="text-foreground-muted">{" …"}</Text> : null}
          </Text>
        )}
      </Pressable>

      <View className="shrink-0 flex-row items-center">
        {showWordAction ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Accept next word"
            onPress={() => {
              void Haptics.selectionAsync();
              props.onAcceptNextWord();
            }}
            className={cn(iconButtonSizeClass, "items-center justify-center active:opacity-70")}
          >
            <View className="size-7 items-center justify-center rounded-[9px] bg-primary/15">
              <SymbolView
                name="arrow.right"
                size={12}
                weight="semibold"
                tintColorClassName="accent-primary-text"
                type="monochrome"
              />
            </View>
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={notice !== null ? "Retry suggestions" : "Next suggestion"}
          accessibilityHint={notice !== null ? undefined : "Long press for fresh suggestions"}
          disabled={props.pending}
          onPress={() => {
            void Haptics.selectionAsync();
            if (notice !== null) {
              props.onRefresh();
            } else {
              props.onCycle();
            }
          }}
          onLongPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            props.onRefresh();
          }}
          className={cn(
            minIconButtonSizeClass,
            "flex-row items-center justify-center gap-1 rounded-full px-1.5 active:bg-subtle active:opacity-70",
          )}
          style={{ opacity: props.pending ? 0.45 : 1 }}
        >
          <SymbolView
            name="arrow.clockwise"
            size={13}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
          {altLabel !== null ? (
            <Text
              className="text-2xs text-foreground-muted"
              style={{ fontVariant: ["tabular-nums"] }}
            >
              {altLabel}
            </Text>
          ) : null}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={notice !== null ? "Dismiss" : "Dismiss suggestion"}
          onPress={() => {
            void Haptics.selectionAsync();
            props.onDismiss();
          }}
          className={cn(
            iconButtonSizeClass,
            "items-center justify-center rounded-full active:bg-subtle active:opacity-70",
          )}
        >
          <SymbolView
            name="xmark"
            size={13}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      </View>
    </View>,
  );
}
export interface ComposerSuggestionTriggerButtonProps {
  readonly size?: "regular" | "large";
  readonly onPress: () => void;
}

/** Compact toolbar trigger to fetch fresh prompt suggestions when no suggestion bar is open. */
export function ComposerSuggestionTriggerButton(props: ComposerSuggestionTriggerButtonProps) {
  const { scale } = useAndroidControlSizing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Suggest prompt"
      onPress={() => {
        void Haptics.selectionAsync();
        props.onPress();
      }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70"
    >
      <SymbolView
        name="text.bubble"
        size={Math.round((props.size === "large" ? 22 : 18) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );
}
/* oxlint-enable t3code/no-untranslated-copy */
