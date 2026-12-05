import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";

import { resolveUserDataPath } from "./DesktopUserData.ts";

it.effect("keeps a separate profile on macOS for a T3 home other than ~/.t3", () =>
  Effect.gen(function* () {
    const profile = (baseDir: string, platform: NodeJS.Platform = "darwin") =>
      resolveUserDataPath({
        appDataDirectory: "/home/me/Library/Application Support",
        isDevelopment: false,
        platform,
        baseDir,
        homeDirectory: "/home/me",
      });
    const upstreamProfile = "/home/me/Library/Application Support/t3code-v2";
    assert.equal(yield* profile("/home/me/.t3-fork"), "/home/me/.t3-fork/desktop-profile");
    assert.equal(yield* profile("/home/me/.t3/"), upstreamProfile);
    assert.equal(yield* profile("/home/me/.t3-fork", "linux"), upstreamProfile);
  }).pipe(Effect.provide(NodeServices.layer)),
);
