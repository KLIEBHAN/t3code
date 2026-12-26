import { createElement, useEffect } from "react";
import { describe, expect, it } from "vite-plus/test";

import { draftCompletions } from "../../../test/draftCompletion.fork";
import { ENVIRONMENT_ID } from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { useSuggestionAlternatives } from "./useSuggestionAlternatives";

interface Probed {
  current?: ReturnType<typeof useSuggestionAlternatives>;
}

function Probe({
  targetKey,
  draft,
  onRender,
}: {
  targetKey: string;
  draft: string;
  onRender: (value: ReturnType<typeof useSuggestionAlternatives>) => void;
}) {
  const value = useSuggestionAlternatives({
    environmentId: ENVIRONMENT_ID,
    targetKey,
    draft,
    enabled: true,
    readContext: () => ({}),
  });
  useEffect(() => onRender(value));
  return null;
}

function setup() {
  const rpc = draftCompletions();
  const probed: Probed = {};
  const element = (targetKey: string, draft: string) =>
    rpc.wrap(
      createElement(Probe, {
        targetKey,
        draft,
        onRender: (value) => {
          probed.current = value;
        },
      }),
    );
  const api = () => {
    if (probed.current === undefined) throw new Error("Probe did not render");
    return probed.current;
  };
  return {
    ...rpc,
    element,
    api,
    mount: (targetKey: string, draft: string) => render(element(targetKey, draft)),
  };
}

describe("useSuggestionAlternatives", () => {
  it("asks once for alternatives to the shown suggestion and then steps through them", async () => {
    using rpc = setup();
    const { mount, api } = rpc;
    await using _screen = await mount("a", "Run the");
    await act(async () => api().cycle(1, "Run the tests"));
    const request = await rpc.request();
    expect(request.input).toEqual({ draft: "Run the", context: {}, alternatives: 3, manual: true });
    await request.reply(" tests", " build", " lint");
    expect(api().suggestion).toBe("Run the build");
    await act(async () => api().cycle(1, "Run the build"));
    expect(api().suggestion).toBe("Run the lint");
    await act(async () => api().cycle(1, "Run the lint"));
    expect(api().suggestion).toBe("Run the tests");
    await act(async () => api().cycle(-1, "Run the tests"));
    expect(api().suggestion).toBe("Run the lint");
    expect(rpc.calls).toHaveLength(1);
  });

  it("completes an empty draft into whole prompts", async () => {
    using rpc = setup();
    const { mount, api } = rpc;
    await using _screen = await mount("a", "");
    await act(async () => api().cycle(1, null));
    const request = await rpc.request();
    await request.reply("Run the tests", "Fix the build");
    expect(api().suggestion).toBe("Run the tests");
  });

  it("drops them once the draft no longer starts with the one they were asked for", async () => {
    using rpc = setup();
    const { mount, api, element } = rpc;
    await using screen = await mount("a", "Run the");
    await act(async () => api().cycle(1, null));
    const request = await rpc.request();
    await request.reply(" tests");
    await screen.rerender(element("a", "Run the te"));
    expect(api().suggestion).toBe("Run the tests");
    await screen.rerender(element("a", ""));
    expect(api().suggestion).toBeNull();
  });

  it("drops a request that is cleared before its reply arrives", async () => {
    using rpc = setup();
    const { mount, api } = rpc;
    await using _screen = await mount("a", "");
    await act(async () => api().cycle(1, null));
    expect(api().pending).toBe(true);
    const request = await rpc.request();
    await act(async () => api().clear());
    expect(api().pending).toBe(false);
    await request.reply("Run the tests");
    expect(api().suggestion).toBeNull();
  });

  it("shows a request as pending only where the draft continues the one asked for", async () => {
    using rpc = setup();
    const { mount, api, element } = rpc;
    await using screen = await mount("a", "Run");
    await act(async () => api().cycle(1, null));
    expect(api().pending).toBe(true);
    await screen.rerender(element("a", "Run the"));
    expect(api().pending).toBe(true);
    await screen.rerender(element("a", ""));
    expect(api().pending).toBe(false);
    await screen.rerender(element("b", "Run"));
    expect(api().pending).toBe(false);
    await screen.rerender(element("a", "Run"));
    expect(api().pending).toBe(true);
    const request = await rpc.request();
    await request.reply();
    expect(api().pending).toBe(false);
  });

  it("refreshes past the cache and shows nothing stale while it loads", async () => {
    using rpc = setup();
    const { mount, api } = rpc;
    await using _screen = await mount("a", "Run the");
    await act(async () => api().cycle(1, null));
    const request = await rpc.request();
    await request.reply(" tests");
    expect(api().suggestion).toBe("Run the tests");
    await act(async () => api().refresh("Run the tests"));
    const refresh = await rpc.request(1);
    expect(refresh.input).toEqual({
      draft: "Run the",
      context: {},
      alternatives: 3,
      manual: true,
      fresh: true,
    });
    expect(api().refreshing).toBe(true);
    expect(api().suggestion).toBeNull();
    // The model repeats the stale suggestion first; the refresh shows the next one.
    await refresh.reply(" tests", " build", " lint");
    expect(api().refreshing).toBe(false);
    expect(api().suggestion).toBe("Run the build");
  });

  it("hides stale suggestions only in the thread and draft the refresh runs for", async () => {
    using rpc = setup();
    const { mount, api, element } = rpc;
    await using screen = await mount("a", "Run the");
    await act(async () => api().refresh(null));
    expect(api().refreshing).toBe(true);
    await screen.rerender(element("b", "Run the"));
    expect(api().refreshing).toBe(false);
    await screen.rerender(element("a", "Run the te"));
    expect(api().refreshing).toBe(false);
    await screen.rerender(element("a", "Run the"));
    expect(api().refreshing).toBe(true);
    const request = await rpc.request();
    await request.reply();
    expect(api().refreshing).toBe(false);
  });

  it("shows nothing in another thread", async () => {
    using rpc = setup();
    const { mount, api, element } = rpc;
    await using screen = await mount("a", "Run the");
    await act(async () => api().cycle(1, null));
    const request = await rpc.request();
    await request.reply(" tests");
    expect(api().suggestion).toBe("Run the tests");
    await screen.rerender(element("b", "Run the"));
    expect(api().suggestion).toBeNull();
  });
});
