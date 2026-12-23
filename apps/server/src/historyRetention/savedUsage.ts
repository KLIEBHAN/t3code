import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  ANTIGRAVITY_CACHE_FILE_NAME,
  decodeAntigravityUsageCache,
} from "../provider/Drivers/antigravityUsageReader.ts";

interface SessionFile {
  readonly path: string;
  readonly info: { readonly size: number; readonly mtimeMs: number; readonly ctimeMs: number };
}

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const stamp = ({ info }: SessionFile) => `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;

/**
 * Whether the usage cache on disk holds what a session's database holds now, so the usage history
 * counts it without the file. Fingerprints match `statDatabases` in `antigravityUsageReader.ts`.
 * Build it once per pass: the cache is large, and only the first question reads it.
 */
export const makeSavedUsage = Effect.fnUntraced(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fingerprints = yield* Effect.cached(
    fs.readFileString(path.join(stateDir, ANTIGRAVITY_CACHE_FILE_NAME)).pipe(
      Effect.flatMap(decodeJson),
      Effect.map(
        (document) =>
          new Map(
            Array.from(decodeAntigravityUsageCache(document), ([database, entry]) => [
              database,
              entry.fingerprint,
            ]),
          ),
      ),
      Effect.orElseSucceed(() => new Map<string, string>()),
    ),
  );
  return (files: ReadonlyArray<SessionFile>) =>
    Effect.map(fingerprints, (saved) => {
      const database = files.find((file) => file.path.endsWith(".db"));
      if (database === undefined) return false;
      const wal = files.find((file) => file.path === `${database.path}-wal` && file.info.size > 0);
      return (
        saved.get(database.path) === `${stamp(database)}/${wal === undefined ? "-" : stamp(wal)}`
      );
    });
});
