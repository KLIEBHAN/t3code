import type { ExpoConfig } from "expo/config";

interface ForkAppConfigInput {
  readonly repoEnv: Record<string, string | undefined>;
  readonly isIosPersonalTeamBuild: boolean;
  readonly iosBundleIdentifier: string;
  readonly developmentAssets: {
    readonly appIcon: string;
    readonly iosIcon: string;
  };
}

const PERSONAL_TEAM_CAPABILITIES_PLUGIN = "./plugins/withoutIosPersonalTeamCapabilities.cjs";

/**
 * Applies Personal Team fork overrides (Apple Team ID, display name, URL scheme, dev icon,
 * keychain group, and plugin ordering) without patching upstream's ExpoConfig literal in place.
 */
export function applyForkAppConfig(config: ExpoConfig, input: ForkAppConfigInput): ExpoConfig {
  if (!input.isIosPersonalTeamBuild) return config;

  const personalTeamAppleTeamId = input.repoEnv.T3CODE_IOS_TEAM_ID?.trim() || undefined;
  const forkAppName = input.repoEnv.T3CODE_MOBILE_APP_NAME?.trim() || undefined;
  const forkScheme = input.repoEnv.T3CODE_MOBILE_SCHEME?.trim() || undefined;

  const {
    appleTeamId: _upstreamTeamId,
    associatedDomains: _upstreamDomains,
    ...restIos
  } = config.ios ?? {};
  const nextIos: NonNullable<ExpoConfig["ios"]> = {
    ...restIos,
    ...(forkAppName ? { icon: input.developmentAssets.iosIcon } : {}),
    ...(personalTeamAppleTeamId ? { appleTeamId: personalTeamAppleTeamId } : {}),
    entitlements: {
      ...restIos.entitlements,
      "keychain-access-groups": [`$(AppIdentifierPrefix)${input.iosBundleIdentifier}`],
    },
  };

  // Expo entitlements mods run in reverse order, so strip Personal Team entitlements first (runs last, after expo-notifications).
  const existingPlugins = (config.plugins ?? []).filter(
    (entry) => (Array.isArray(entry) ? entry[0] : entry) !== PERSONAL_TEAM_CAPABILITIES_PLUGIN,
  );

  return {
    ...config,
    ...(forkAppName ? { name: forkAppName, icon: input.developmentAssets.appIcon } : {}),
    ...(forkScheme ? { scheme: forkScheme } : {}),
    ios: nextIos,
    plugins: [PERSONAL_TEAM_CAPABILITIES_PLUGIN, ...existingPlugins],
  };
}
