import { ForkDeviceUpdates } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ForkDeviceUpdates));

/** Read the updater's atomic snapshot only when a client opens the updates view. */
export const readForkDeviceUpdates = Effect.fn("ForkDeviceUpdates.read")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const env = yield* HostProcess.Environment;
    const home = yield* HostProcess.HomeDirectory;
    const directory = env.FORK_STATE_DIR || path.join(home, "workspace", "t3code-fork-build");
    const file = path.join(directory, "device-updates.json");
    const info = yield* fs.stat(file);
    if (info.type !== "File" || Number(info.size) > 16_384) return null;
    return yield* decode(yield* fs.readFileString(file));
  },
  Effect.orElseSucceed(() => null),
);
