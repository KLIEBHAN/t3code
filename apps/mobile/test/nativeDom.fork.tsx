import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";
import type { ReactNode } from "react";
import type { PressableProps, ScrollViewProps, SwitchProps, ViewProps } from "react-native";

// The iPhone host for the jsdom project. Native events enter React through DOM controls.
export const Platform = { OS: "ios", Version: "26.0", isPad: false };
export const StyleSheet = { hairlineWidth: 1 };
export const useWindowDimensions = () => ({ width: 393, height: 852, scale: 3, fontScale: 1 });
export const useColorScheme = () => "light";
export const manufacturer = "Apple";
export const AccessibilityInfo = {
  announceForAccessibility(message: string) {
    window.dispatchEvent(new CustomEvent("announcement", { detail: message }));
  },
};

export function View({ children, testID, className }: ViewProps) {
  return (
    <div data-testid={testID} className={className}>
      {children}
    </div>
  );
}

export function Text({ children }: { children?: ReactNode }) {
  return <span>{children}</span>;
}

export function ScrollView({ children, horizontal, style }: ScrollViewProps) {
  return (
    <div
      data-horizontal={Boolean(horizontal)}
      data-max-height={style && "maxHeight" in style ? style.maxHeight : undefined}
    >
      {children}
    </div>
  );
}

export function Pressable(
  props: Omit<PressableProps, "onPress" | "onLongPress"> & {
    onPress?: () => void;
    onLongPress?: () => void;
  },
) {
  const { accessibilityState: state, children, style } = props;
  return (
    <button
      type="button"
      role={props.accessibilityRole}
      aria-label={props.accessibilityLabel}
      aria-checked={state?.checked}
      aria-expanded={state?.expanded}
      aria-pressed={state?.selected}
      className={props.className}
      data-hint={props.accessibilityHint}
      data-max-width={style && "maxWidth" in style ? style.maxWidth : undefined}
      disabled={props.disabled ?? false}
      onClick={props.onPress}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onLongPress?.();
      }}
    >
      {typeof children === "function" ? children({ pressed: false }) : children}
    </button>
  );
}

export function Switch({ accessibilityLabel, disabled, value, onValueChange }: SwitchProps) {
  return (
    <input
      type="checkbox"
      role="switch"
      aria-label={accessibilityLabel}
      disabled={disabled}
      checked={value}
      onChange={(event) => onValueChange?.(event.currentTarget.checked)}
    />
  );
}

export function FormSheet({ children, isOpen }: { children: ReactNode; isOpen: boolean }) {
  return isOpen ? <div role="dialog">{children}</div> : null;
}

export function ScreenStackHeaderConfig({ title }: { title: string }) {
  return <h2>{title}</h2>;
}

export function SymbolView({ name }: { name: string }) {
  return <span data-symbol={name} />;
}

export function Svg({ children, testID, accessibilityLabel }: ViewProps) {
  return (
    <svg data-testid={testID} aria-label={accessibilityLabel}>
      {children}
    </svg>
  );
}

export function Path({ d }: { d: string }) {
  return <path d={d} />;
}

export const withUniwind = <T,>(component: T) => component;
export const useResolveClassNames = () => ({});
export const requireOptionalNativeModule = () => null;
export const isGlassEffectAPIAvailable = () => true;
export const selectionAsync = () => Promise.resolve();
export const impactAsync = selectionAsync;
export const ImpactFeedbackStyle = { Light: "light" };
export const ReduceMotion = { System: "system" };
export const FadeIn = { duration: () => ({ reduceMotion: () => undefined }) };
export const FadeOut = FadeIn;
export default { View };

function Contents({ children }: { children: ReactNode }) {
  return children;
}

export {
  Contents as GlassView,
  Contents as Screen,
  Contents as ScreenStack,
  Contents as ScrollViewMarker,
  Contents as ScopedTheme,
  Contents as ScopedVariables,
};

// Tests seed each registry directly. Loading the device runtimes would open the keychain and SQLite.
export const layer = Layer.empty;
export const connectionAtomRuntime = Atom.runtime(layer);
