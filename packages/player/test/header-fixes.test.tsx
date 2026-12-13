import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { countFailedRequests } from "../src/panels/network";
import { parseDeepLink } from "../src/player/deepLink";
import { Header } from "../src/player/Header";
import { TooltipProvider } from "../src/ui/tooltip";
import { makeRecording, net } from "./fixtures";

const recording = makeRecording([]);

function header(durationMs: number) {
  return (
    <TooltipProvider>
      <Header manifest={recording.manifest} durationMs={durationMs} dark={false} onToggleTheme={() => {}} />
    </TooltipProvider>
  );
}

describe("Header duration", () => {
  // In the mono font a normal space is as wide as a digit, so "32 s" looked like "32  s".
  it("uses a narrow no-break space between number and unit", () => {
    render(header(32_400));
    expect(screen.getByTestId("header-duration").textContent).toBe("32\u202fs");
  });

  it("has no normal space in minutes either", () => {
    render(header(125_000));
    expect(screen.getByTestId("header-duration").textContent).toBe("2\u202fmin\u202f5\u202fs");
  });
});

describe("Failed requests: one rule for the header and the Network badge", () => {
  const events: RecordingEvent[] = [
    net(500, { status: 500 }),
    net(1000, { status: 404, url: "http://cdn.x.test/logo.png" }), // Same site: first party.
    net(1500, { failed: "net::ERR_FAILED", status: undefined }),
    net(2000, { status: 500, url: "https://tracker.other.test/hit" }), // Third party: not counted.
    net(4000, { status: 200 }),
    net(6000, { status: 503 }),
  ];
  const rec = {
    ...makeRecording(events),
    marks: [
      { id: "m1", atMs: 0, label: "1. Open", author: "Claude" },
      { id: "m2", atMs: 5000, label: "2. Save", author: "Claude" },
    ],
  };

  it("countFailedRequests counts first-party failures only", () => {
    expect(countFailedRequests(events, rec.manifest.env.url)).toBe(4);
  });

  it("with All, the badge and the header show the same number", () => {
    render(<LookHerePlayer recording={rec} media={{}} link={parseDeepLink("#t=1&tab=network&scope=all")} />);
    expect(screen.getByRole("banner").textContent).toContain("4 failed requests");
    const badge = within(screen.getByRole("tab", { name: /Network/ })).getByTestId("tab-badge");
    expect(badge.getAttribute("aria-label")).toBe("4 failed requests");
  });

  it("with This step, the badge counts the step by the same rule; the header still counts all", () => {
    render(<LookHerePlayer recording={rec} media={{}} link={parseDeepLink("#t=1&tab=network")} />);
    expect(screen.getByRole("banner").textContent).toContain("4 failed requests");
    const badge = within(screen.getByRole("tab", { name: /Network/ })).getByTestId("tab-badge");
    expect(badge.getAttribute("aria-label")).toBe("3 failed requests");
  });
});
