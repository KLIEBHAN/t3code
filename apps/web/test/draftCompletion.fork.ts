import { RegistryContext } from "@effect/atom-react";
import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { PlatformConnectionSource } from "@t3tools/client-runtime/platform";
import {
  type DraftCompletionInput,
  type DraftCompletionResult,
  WS_METHODS,
} from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";
import { createElement, type ReactNode } from "react";
import { expect, vi } from "vite-plus/test";

import { ConnectionDriver } from "../../../packages/client-runtime/src/connection/driver";
import * as Platform from "~/connection/platform";
import { connectionAtomRuntime } from "~/connection/runtime";
import * as Runtime from "~/lib/runtime";
import { answerRpc, fakeDriver, installFakeEnvironment } from "./fakeEnvironment";
import { act } from "./render";

// The first completion can arrive before the browser discovers its environment.
const connection = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const source = yield* PlatformConnectionSource.PlatformConnectionSource;
    yield* source.registrations.pipe(Stream.take(1), Stream.runForEach(registry.reconcilePlatform));
  }),
).pipe(
  Layer.provideMerge(EnvironmentRegistry.layer),
  Layer.provide(Layer.succeed(ConnectionDriver, fakeDriver)),
  Layer.provideMerge(Platform.layer),
  Layer.provideMerge(Runtime.layer),
);

export function draftCompletions() {
  using stack = new DisposableStack();
  stack.use(installFakeEnvironment([]));
  const registry = AtomRegistry.make({
    initialValues: [[connectionAtomRuntime.layer, connection]],
  });
  stack.defer(() => registry.dispose());
  const calls: Array<{
    readonly input: DraftCompletionInput;
    readonly reply: (...completions: ReadonlyArray<string>) => Promise<void>;
  }> = [];
  stack.use(
    answerRpc(WS_METHODS.serverCompleteDraft, (input: DraftCompletionInput) =>
      Effect.callback<DraftCompletionResult>((resume) => {
        calls.push({
          input,
          reply: (...completions) =>
            act(() => resume(Effect.succeed({ completion: completions[0] ?? null, completions }))),
        });
      }),
    ),
  );
  const scope = stack.move();
  return {
    calls,
    async request(index = 0) {
      await vi.waitFor(() => expect(calls).toHaveLength(index + 1));
      return calls[index]!;
    },
    wrap: (ui: ReactNode) => createElement(RegistryContext, { value: registry }, ui),
    [Symbol.dispose]: () => scope.dispose(),
  };
}
