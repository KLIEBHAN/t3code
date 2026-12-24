import * as Duration from "effect/Duration";

/**
 * Spaces out the automatic pull of roots whose remote does not move: after the first pass that
 * finds a root as the last one left it, the wait doubles with each further one, from the fetch
 * interval up to `max`. `state` is what the pass saw, undefined when it pulled or saw nothing.
 */
export const makeQuietRoots = () => {
  const roots = new Map<string, { readonly state: string; readonly quietPasses: number }>();
  return (input: {
    readonly cwd: string;
    readonly state: string | undefined;
    readonly interval: Duration.Duration;
    readonly max: Duration.Duration;
  }): number => {
    const { cwd, state } = input;
    if (state === undefined) {
      roots.delete(cwd);
      return 0;
    }
    const last = roots.get(cwd);
    const quietPasses = last?.state === state ? last.quietPasses + 1 : 0;
    roots.set(cwd, { state, quietPasses });
    if (quietPasses === 0) return 0;
    return Math.min(
      Duration.toMillis(input.interval) * 2 ** (quietPasses - 1),
      Duration.toMillis(input.max),
    );
  };
};
