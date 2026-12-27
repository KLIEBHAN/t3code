import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";

/** Fork: the inbox button in an iOS header, with the number of threads that wait on the user. */
export function NeedsYouHeaderButton(props: {
  readonly accessibilityLabel: string;
  readonly waiting: number;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      className="size-11 items-center justify-center active:opacity-60"
    >
      <SymbolView
        // Android's header takes an action instead; see WorkspaceListHeader.android.tsx.
        name={{ ios: "tray", android: "chat_bubble" }}
        size={25}
        tintColorClassName="accent-foreground"
        type="monochrome"
      />
      {props.waiting === 0 ? null : (
        <View className="absolute top-0.5 right-0 h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1">
          <Text
            allowFontScaling={false}
            className="font-t3-bold text-2xs leading-none text-primary-foreground"
          >
            {props.waiting > 9 ? "9+" : props.waiting}
          </Text>
        </View>
      )}
    </Pressable>
  );
}
