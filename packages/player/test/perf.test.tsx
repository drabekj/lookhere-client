import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { Panels } from "../src/panels/Panels";
import { makeRecording, net, view } from "./fixtures";
import { ROW_PX, VIEWPORT_PX, useLayoutMocks } from "./virtual";

useLayoutMocks();

/** The strict 200 ms budget runs only with PERF=1 (`pnpm test:perf`): wall-clock time in jsdom is noisy under a parallel run. */
const BUDGET_MS = process.env.PERF === "1" ? 200 : 4000;

describe("perf", () => {
  it("perf: 5,000 network events render with fewer than 60 row elements in the DOM, and the first render < 200 ms in jsdom", () => {
    const events: RecordingEvent[] = [];
    for (let i = 0; i < 5000; i++) events.push(net(i * 120, { status: i % 50 === 0 ? 500 : 200 }));
    const ex = makeRecording(events);
    // Warm up module code (first JSX import, Radix), so the timing is the render itself.
    render(<Panels recording={makeRecording([net(0)])} view={view()} tab={3} />).unmount();

    const start = performance.now();
    render(<Panels recording={ex} view={view(300_000)} tab={3} />);
    const ms = performance.now() - start;

    const rows = within(screen.getByRole("list", { name: "Network" })).getAllByRole("listitem");
    // A full viewport of rows (not a 0-height list), and no more than the overscan on top.
    expect(rows.length).toBeGreaterThanOrEqual(VIEWPORT_PX / ROW_PX);
    expect(rows.length).toBeLessThan(60);
    expect(document.querySelectorAll("[data-index]").length).toBeLessThan(60);
    expect(ms).toBeLessThan(BUDGET_MS);
  });
});
