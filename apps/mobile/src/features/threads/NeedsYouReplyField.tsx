/* oxlint-disable t3code/no-untranslated-copy -- fork text stays English */
import { type RefObject, useEffect, useRef, useState } from "react";
import { type TextInputInstance, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { getComposerDraftSnapshot, setComposerDraftText } from "../../state/use-composer-drafts";

/** Fork: edits the text of a thread's composer draft from the inbox. */
export function NeedsYouReplyField(props: {
  readonly inputRef: RefObject<TextInputInstance | null>;
  readonly draftKey: string;
  readonly text: string;
  readonly disabled: boolean;
  readonly canSend: boolean;
  readonly onSend: () => void;
}) {
  const { inputRef, draftKey, text } = props;
  // A controlled value discards iOS's pending autocorrection, so the input owns its text.
  const [initialText] = useState(text);
  const nativeText = useRef(text);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes an accepted suggestion or a draft loaded late into the uncontrolled native input
  useEffect(() => {
    if (text === nativeText.current) return;
    // `text` can trail fast typing; the stored draft does not.
    const stored = getComposerDraftSnapshot(draftKey).text;
    if (stored === nativeText.current) return;
    nativeText.current = stored;
    inputRef.current?.setNativeProps({ text: stored });
  }, [draftKey, inputRef, text]);
  return (
    <View className="flex-row items-end gap-2">
      <View className="max-h-[120px] min-h-[48px] min-w-0 flex-1">
        {/* An input without a controlled value does not grow with its lines, so a hidden copy does. */}
        <Text
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="border border-transparent px-3.5 py-3 font-sans text-base opacity-0"
        >
          {`${text}\u200b`}
        </Text>
        <TextInput
          ref={inputRef}
          accessibilityLabel="Reply"
          defaultValue={initialText}
          multiline
          editable={!props.disabled}
          onChangeText={(value) => {
            nativeText.current = value;
            setComposerDraftText(draftKey, value);
          }}
          placeholder="Write a reply"
          className="absolute inset-0 rounded-2xl border border-input-border bg-input px-3.5 py-3 font-sans text-base text-foreground"
        />
      </View>
      <IconButton
        accessibilityLabel="Send reply"
        icon="arrow.up"
        variant="primary"
        disabled={!props.canSend}
        onPress={props.onSend}
      />
    </View>
  );
}
