import { describe, expect, it } from "vite-plus/test";

import { draftCompletions } from "../../../test/draftCompletion.fork";
import { ENVIRONMENT_ID } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { useDraftCompletion } from "./useDraftCompletion";

function Probe({ targetKey, draft, model }: { targetKey: string; draft: string; model?: string }) {
  const { suggestion } = useDraftCompletion({
    environmentId: ENVIRONMENT_ID,
    targetKey,
    draft,
    enabled: true,
    model: model === undefined ? undefined : { instanceId: "pi", model },
    readContext: () => ({}),
  });
  return <output>{suggestion ?? "none"}</output>;
}

const shown = (container: HTMLElement) => container.querySelector("output")?.textContent;

describe("useDraftCompletion", () => {
  it("shows the completion for the draft it asked about after typing pauses", async () => {
    using rpc = draftCompletions();
    await using screen = await render(rpc.wrap(<Probe targetKey="a" draft="Run the" />));
    const request = await rpc.request();
    expect(request.input.draft).toBe("Run the");
    await request.reply(" tests");
    expect(shown(screen.container)).toBe("Run the tests");
  });

  it("drops a reply from another thread with the same draft and asks again there", async () => {
    using rpc = draftCompletions();
    await using screen = await render(rpc.wrap(<Probe targetKey="a" draft="Run the" />));
    const first = await rpc.request();
    await screen.rerender(rpc.wrap(<Probe targetKey="b" draft="Run the" />));
    await first.reply(" tests from thread a");
    expect(shown(screen.container)).toBe("none");
    const second = await rpc.request(1);
    await second.reply(" tests from thread b");
    expect(shown(screen.container)).toBe("Run the tests from thread b");
  });

  it("drops the answer of a model the user switched away from and asks the new one", async () => {
    using rpc = draftCompletions();
    await using screen = await render(
      rpc.wrap(<Probe targetKey="a" draft="Run the" model="cpa/cpa-small" />),
    );
    const first = await rpc.request();
    expect(first.input.model).toBe("cpa/cpa-small");
    await first.reply(" tests");
    expect(shown(screen.container)).toBe("Run the tests");
    await screen.rerender(rpc.wrap(<Probe targetKey="a" draft="Run the" model="cpa/cpa-pro" />));
    expect(shown(screen.container)).toBe("none");
    const second = await rpc.request(1);
    expect(second.input.model).toBe("cpa/cpa-pro");
    await second.reply(" whole suite");
    expect(shown(screen.container)).toBe("Run the whole suite");
  });
});
