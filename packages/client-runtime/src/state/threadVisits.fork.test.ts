import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import type { VisitThreadInput } from "../operations/commands.ts";
import { makeThreadOpenLedger } from "./threadSearch.ts";
import { createThreadVisitTracker, VISIT_DISPATCH_THROTTLE_MS } from "./threadVisits.ts";

const environmentId = EnvironmentId.make("env-visits-fork");

interface Shell {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly updatedAt: string;
  readonly lastVisitedAt?: string | null;
  readonly opens?: { readonly openedAt: number } | null;
  readonly latestRun: { readonly completedAt: string | null } | null;
  readonly wokeAt?: string | null;
}

function at(seconds: number) {
  return `2026-01-01T00:00:${String(seconds).padStart(2, "0")}.000Z`;
}

function setup(threadName: string, initial: Omit<Shell, "environmentId" | "id"> | null) {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  const threadId = ThreadId.make(threadName);
  const ref = { environmentId, threadId };
  const shellAtom = Atom.make<Shell | null>(
    initial === null ? null : { environmentId, id: threadId, ...initial },
  );
  const visits: Array<VisitThreadInput> = [];
  const attempts: Array<VisitThreadInput> = [];
  let online = true;
  let pendingResult: Effect.Effect<void, string> | undefined;
  const sessionGenerationAtom = Atom.make(1);
  const tracker = createThreadVisitTracker({
    threadOpens: makeThreadOpenLedger(),
    threadShellAtom: () => shellAtom,
    sessionGenerationAtom: () => sessionGenerationAtom,
    visit: {
      label: "test-visit",
      run: (_registry, value) =>
        Effect.suspend(() => {
          attempts.push(value.input);
          const pending = pendingResult;
          pendingResult = undefined;
          if (online) visits.push(value.input);
          if (pending) return pending;
          if (!online) return Effect.fail("disconnected");
          return Effect.void;
        }),
    },
    markLocalVisit: () => undefined,
  });
  const registry = AtomRegistry.make();
  return {
    ref,
    visits,
    attempts,
    deferNextVisit: () => {
      const deferred = Deferred.makeUnsafe<void, string>();
      pendingResult = Deferred.await(deferred);
      return () => Deferred.doneUnsafe(deferred, Effect.fail("disconnected"));
    },
    reconnect: () => registry.set(sessionGenerationAtom, registry.get(sessionGenerationAtom) + 1),
    mount: () => registry.mount(tracker(ref)),
    setOnline: (value: boolean) => {
      online = value;
    },
    update: (patch: Partial<Shell>) => {
      const current = registry.get(shellAtom);
      registry.set(shellAtom, {
        environmentId,
        id: threadId,
        updatedAt: at(0),
        latestRun: null,
        ...current,
        ...patch,
      });
    },
    [Symbol.dispose]: () => vi.useRealTimers(),
  };
}

it("preserves mark-unread when retrying a failed open on an already-read thread", async () => {
  using t = setup("thread-mark-unread-open-retry", {
    updatedAt: at(10),
    lastVisitedAt: at(10),
    opens: { openedAt: 1_000 },
    latestRun: null,
  });
  t.setOnline(false);
  t.mount();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.attempts).toEqual([{ threadId: t.ref.threadId, visitedAt: at(10), opened: true }]);

  t.update({ lastVisitedAt: at(5) });

  t.reconnect();
  await vi.advanceTimersByTimeAsync(VISIT_DISPATCH_THROTTLE_MS);
  expect(t.attempts).toEqual([
    { threadId: t.ref.threadId, visitedAt: at(10), opened: true },
    { threadId: t.ref.threadId, visitedAt: at(5), opened: true },
  ]);

  t.setOnline(true);
  t.reconnect();
  await vi.advanceTimersByTimeAsync(VISIT_DISPATCH_THROTTLE_MS);
  expect(t.visits).toEqual([{ threadId: t.ref.threadId, visitedAt: at(5), opened: true }]);

  t.update({ lastVisitedAt: at(5), opens: { openedAt: 2_000 } });
  await vi.advanceTimersByTimeAsync(VISIT_DISPATCH_THROTTLE_MS);
  expect(t.visits).toEqual([{ threadId: t.ref.threadId, visitedAt: at(5), opened: true }]);

  t.update({ updatedAt: at(20), lastVisitedAt: at(5) });
  await vi.advanceTimersByTimeAsync(VISIT_DISPATCH_THROTTLE_MS);
  expect(t.visits).toEqual([
    { threadId: t.ref.threadId, visitedAt: at(5), opened: true },
    { threadId: t.ref.threadId, visitedAt: at(20) },
  ]);
});

it("does not re-send opened after a lost ack once a later shell echo confirms the open", async () => {
  using t = setup("thread-confirmed-open-echo", {
    updatedAt: at(10),
    lastVisitedAt: at(10),
    latestRun: null,
    opens: { openedAt: 100 },
  });
  const failAck = t.deferNextVisit();
  t.mount();
  expect(t.attempts).toEqual([{ threadId: t.ref.threadId, visitedAt: at(10), opened: true }]);

  failAck();
  await vi.advanceTimersByTimeAsync(0);

  t.update({ opens: { openedAt: 200 } });
  t.reconnect();
  await vi.advanceTimersByTimeAsync(VISIT_DISPATCH_THROTTLE_MS);
  expect(t.attempts).toHaveLength(1);
});
