// Fork: touch-friendly prompt-suggestion and quick-reply bar rendered directly above the mobile composer.
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { formatSuggestionPreview, type QuickReplyOption } from "./composerSuggestions";
import type { ComposerSuggestionNotice } from "./useComposerSuggestions";

const BAR_ENTERING = FadeIn.duration(150).reduceMotion(ReduceMotion.System);
const BAR_EXITING = FadeOut.duration(110).reduceMotion(ReduceMotion.System);
const EMPTY_QUICK_REPLIES: ReadonlyArray<QuickReplyOption> = [];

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
  const { width: windowWidth } = useWindowDimensions();
  const [selection, setSelection] = useState<{
    readonly scopeKey: string | null;
    readonly optionId: string;
  } | null>(null);

  const quickReplies = props.quickReplies ?? EMPTY_QUICK_REPLIES;
  const quickRepliesLoading = props.quickRepliesLoading === true;
  const quickReplyScopeKey = props.quickReplyScopeKey ?? null;
  const showQuickReplies =
    props.draft.trim().length === 0 && (quickReplies.length > 0 || quickRepliesLoading);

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
        <View className="rounded-2xl border border-border bg-card">{content}</View>
      )}
    </Animated.View>
  );

  if (showQuickReplies) {
    const canSend = props.canSendQuickReply !== false && props.onSendQuickReply !== undefined;
    // Match platform minimum touch targets (44pt iOS, 48dp Android) inside the pressable itself so parent bounds never clip hit areas.
    const touchTargetHeightClass = Platform.OS === "android" ? "min-h-[48px]" : "min-h-[44px]";
    const iconButtonSizeClass = Platform.OS === "android" ? "size-[48px]" : "size-[44px]";
    // Cap horizontal chip width to ~72% of viewport (max 320pt) so a second chip peeks in as a scroll affordance.
    const maxChipWidth = Math.max(160, Math.min(Math.round(windowWidth * 0.72), 320));
    const headerTitle =
      quickRepliesLoading && quickReplies.length === 0
        ? "Loading replies…"
        : (props.quickReplyHeadline ?? "Suggested replies");

    return wrapSurface(
      <View>
        {selectedOption !== null ? (
          <View className="border-b border-border-subtle px-3 pb-1 pt-2.5">
            <ScrollView
              nestedScrollEnabled
              keyboardShouldPersistTaps="always"
              style={{ maxHeight: 120 }}
            >
              <Text textRole="footnote" className="text-foreground">
                {selectedOption.prompt}
              </Text>
            </ScrollView>
            <View className="mt-1 flex-row items-center justify-end gap-1.5">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Edit reply in composer"
                onPress={() => {
                  void Haptics.selectionAsync();
                  setSelection(null);
                  props.onFillQuickReply?.(selectedOption.prompt);
                }}
                className={cn(touchTargetHeightClass, "justify-center active:opacity-70")}
              >
                <View className="min-h-[34px] flex-row items-center gap-1 rounded-lg border border-border bg-subtle px-2.5 py-1.5">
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
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  setSelection(null);
                  props.onSendQuickReply?.(selectedOption.prompt);
                }}
                className={cn(touchTargetHeightClass, "justify-center active:opacity-80")}
                style={{ opacity: canSend ? 1 : 0.45 }}
              >
                <View className="min-h-[34px] flex-row items-center gap-1 rounded-lg bg-primary px-3 py-1.5">
                  <SymbolView
                    name="arrow.up"
                    size={12}
                    weight="semibold"
                    tintColorClassName="accent-primary-foreground"
                    type="monochrome"
                  />
                  <Text className="text-xs font-t3-medium text-primary-foreground">Send</Text>
                </View>
              </Pressable>
            </View>
          </View>
        ) : null}

        <View className={cn(touchTargetHeightClass, "flex-row items-center gap-1 pl-3 pr-0.5")}>
          <Text
            accessibilityLiveRegion={quickRepliesLoading ? "polite" : undefined}
            numberOfLines={1}
            ellipsizeMode="tail"
            className="min-w-0 flex-1 text-2xs font-t3-medium text-foreground-muted"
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
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            contentContainerStyle={{
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingTop: 0,
              paddingBottom: 6,
            }}
          >
            {quickReplies.map((option) => {
              const isSelected = selectedOption?.id === option.id;
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole="button"
                  accessibilityLabel={
                    option.recommended ? `${option.prompt}, recommended` : option.prompt
                  }
                  accessibilityHint={
                    isSelected
                      ? "Tap to hide preview, long press to edit in composer"
                      : "Tap to preview, long press to edit in composer"
                  }
                  accessibilityState={{ selected: isSelected }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    const openingPreview = !(
                      selection !== null &&
                      selection.scopeKey === quickReplyScopeKey &&
                      selection.optionId === option.id
                    );
                    if (openingPreview) {
                      props.onPreviewQuickReply?.();
                    }
                    setSelection(
                      openingPreview ? { scopeKey: quickReplyScopeKey, optionId: option.id } : null,
                    );
                  }}
                  onLongPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    setSelection(null);
                    props.onFillQuickReply?.(option.prompt);
                  }}
                  className={cn(touchTargetHeightClass, "justify-center active:opacity-75")}
                  style={{ maxWidth: maxChipWidth, opacity: quickRepliesLoading ? 0.55 : 1 }}
                >
                  <View
                    className={cn(
                      "min-h-[34px] flex-row items-center gap-1.5 rounded-xl border px-3 py-1.5",
                      isSelected
                        ? "border-primary bg-update"
                        : option.recommended
                          ? "border-inline-skill-border bg-inline-skill-background"
                          : "border-border bg-subtle",
                    )}
                  >
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="tail"
                      className={cn(
                        "shrink text-xs",
                        isSelected
                          ? "font-t3-medium text-update-foreground"
                          : option.recommended
                            ? "font-t3-medium text-foreground"
                            : "text-foreground",
                      )}
                    >
                      {option.label}
                    </Text>
                    {option.recommended ? (
                      <Text
                        className={cn(
                          "shrink-0 text-3xs font-t3-medium",
                          isSelected ? "text-update-foreground" : "text-primary-text",
                        )}
                      >
                        Recommended
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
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
    <View className="min-h-[40px] flex-row items-center gap-1 py-1 pl-3 pr-1.5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={preview === null ? statusCopy : "Accept suggestion"}
        disabled={preview === null}
        onPress={() => {
          void Haptics.selectionAsync();
          props.onAcceptAll();
        }}
        className="min-w-0 flex-1 py-1 pr-1 active:opacity-65"
      >
        {preview === null ? (
          <Text
            accessibilityLiveRegion="polite"
            textRole="footnote"
            numberOfLines={1}
            className="text-foreground-muted"
          >
            {statusCopy}
          </Text>
        ) : (
          <Text textRole="footnote" numberOfLines={2} ellipsizeMode="tail">
            {preview.prefix.length > 0 ? (
              <Text textRole="footnote" className="text-foreground-muted">
                {preview.prefix}
              </Text>
            ) : null}
            <Text textRole="footnote" className="text-foreground">
              {preview.remainder}
            </Text>
            {props.pending ? (
              <Text textRole="footnote" className="text-foreground-muted">
                {" …"}
              </Text>
            ) : null}
          </Text>
        )}
      </Pressable>

      <View className="shrink-0 flex-row items-center gap-0.5">
        {showWordAction ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Accept next word"
            hitSlop={6}
            onPress={() => {
              void Haptics.selectionAsync();
              props.onAcceptNextWord();
            }}
            className="h-8 min-w-8 items-center justify-center rounded-full bg-subtle px-2 active:opacity-65"
          >
            <SymbolView
              name="arrow.right"
              size={13}
              tintColorClassName="accent-icon"
              type="monochrome"
            />
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={notice !== null ? "Retry suggestions" : "Next suggestion"}
          accessibilityHint={notice !== null ? undefined : "Long press for fresh suggestions"}
          disabled={props.pending}
          hitSlop={6}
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
          className="h-8 min-w-8 flex-row items-center justify-center gap-1 rounded-full px-1.5 active:bg-subtle active:opacity-70"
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
          hitSlop={6}
          onPress={() => {
            void Haptics.selectionAsync();
            props.onDismiss();
          }}
          className="h-8 w-8 items-center justify-center rounded-full active:bg-subtle active:opacity-70"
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
