// Fork: verifies Personal Team iOS builds omit restricted capabilities and honor fork overrides.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { type ExportedConfig, type StaticPlugin, withPlugins } from "expo/config-plugins";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { BRAND_ASSET_PATHS } from "../../scripts/lib/brand-assets.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("applies Personal Team bundle id, team id, name, scheme, and strips restricted entitlements", async () => {
  vi.resetModules();
  const buildEnv = {
    APP_VARIANT: "production",
    T3CODE_IOS_PERSONAL_TEAM: "1",
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: "com.kliebhan.t3code-fork",
    T3CODE_IOS_TEAM_ID: "Q8MH2BGE2S",
    T3CODE_MOBILE_APP_NAME: "T3 Code (Fork)",
    T3CODE_MOBILE_SCHEME: "t3code-fork",
    T3CODE_MOBILE_UPDATES_ENABLED: "0",
  };
  // Expo copies the loaded values into process.env. Track those writes for unstubAllEnvs.
  for (const [key, value] of Object.entries(buildEnv)) vi.stubEnv(key, value);
  vi.stubEnv("EXPO_NO_TYPESCRIPT_SETUP", "1");

  // Exercise the real loader without picking up credentials from the developer's .env files.
  using root = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "t3-mobile-config-"));
  const source = await import("../../scripts/lib/public-config.ts");
  const { loadRepoEnv } = source;
  using _env = vi
    .spyOn(source, "loadRepoEnv")
    .mockImplementationOnce(() => loadRepoEnv({ repoRoot: root.path, baseEnv: buildEnv }));
  const config = (await import("./app.config.ts")).default;
  expect(config.name).toBe("T3 Code (Fork)");
  expect(config.scheme).toBe("t3code-fork");
  expect(config.icon).toBe(`../../${BRAND_ASSET_PATHS.developmentIosIconPng}`);
  expect(config.updates?.enabled).toBe(false);
  expect(config.ios?.bundleIdentifier).toBe("com.kliebhan.t3code-fork");
  expect(config.ios?.appleTeamId).toBe("Q8MH2BGE2S");
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.ios?.entitlements?.["keychain-access-groups"]).toEqual([
    "$(AppIdentifierPrefix)com.kliebhan.t3code-fork",
  ]);
  const pluginNames = (config.plugins ?? []).map((entry) =>
    Array.isArray(entry) ? entry[0] : entry,
  );
  // Expo entitlements mods run in reverse order, so the stripper must precede expo-notifications.
  expect(pluginNames.indexOf("./plugins/withoutIosPersonalTeamCapabilities.cjs")).toBe(0);
  expect(pluginNames.indexOf("expo-notifications")).toBeGreaterThan(0);

  const plugins: (string | StaticPlugin<unknown>)[] = [];
  for (const entry of config.plugins ?? []) {
    if (typeof entry === "string") {
      plugins.push(entry);
    } else if (entry.length === 1) {
      plugins.push(entry[0]);
    } else if (entry.length === 2) {
      plugins.push([entry[0], entry[1]]);
    }
  }
  const resolvedConfig: ExportedConfig = withPlugins(
    {
      ...config,
      _internal: { projectRoot: import.meta.dirname },
    },
    plugins,
  );
  const entitlementsMod = resolvedConfig.mods?.ios?.entitlements;
  expect(entitlementsMod).toBeTypeOf("function");
  if (!entitlementsMod) {
    throw new Error("Expected iOS entitlements mod chain to be defined");
  }
  const evaluated = await entitlementsMod({
    ...resolvedConfig,
    modResults: { ...config.ios?.entitlements },
    modRequest: {
      projectRoot: import.meta.dirname,
      platformProjectRoot: `${import.meta.dirname}/ios`,
      modName: "entitlements",
      platform: "ios",
      introspect: true,
    },
    modRawConfig: config,
  });
  expect(evaluated.modResults["aps-environment"]).toBeUndefined();
  expect(evaluated.modResults["com.apple.developer.applesignin"]).toBeUndefined();
  expect(evaluated.modResults["com.apple.security.application-groups"]).toBeUndefined();
  expect(evaluated.modResults["keychain-access-groups"]).toEqual([
    "$(AppIdentifierPrefix)com.kliebhan.t3code-fork",
  ]);
});
