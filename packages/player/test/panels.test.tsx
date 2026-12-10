import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { Panels } from "../src/panels/Panels";
import { curlCommand } from "../src/panels/NetworkDrawer";
import { redactionText } from "../src/panels/InfoPanel";
import { makeRecording, net, view } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

const events: RecordingEvent[] = [
  { t: 100, type: "console", level: "log", text: "app ready" },
  { t: 200, type: "console", level: "warn", text: "slow render" },
  { t: 300, type: "console", level: "error", text: "Save failed: 500", source: { url: "http://x.test/app.js", line: 12 } },
  { t: 400, type: "error", text: "TypeError: x is undefined" },
  { t: 500, type: "console", level: "info", text: "retrying" },
  net(600),
  net(700, { url: "http://x.test/api/save", method: "POST", status: 500, resBody: '{"error":"db down","code":42}' }),
  net(800, { url: "http://x.test/missing.png", status: 404, resourceType: "Image", bodyNote: "not-captured" }),
  net(900, { url: "http://x.test/api/slow", status: undefined, failed: "net::ERR_TIMED_OUT" }),
];

describe("panels", () => {
  it('console filter "Errors" shows only error/console.error rows', () => {
    render(<Panels recording={makeRecording(events)} view={view(10_000)} tab={2} />);
    const list = screen.getByRole("list", { name: "Console" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(screen.getByRole("radio", { name: "Errors" }));
    const rows = within(screen.getByRole("list", { name: "Console" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Save failed: 500"),
      expect.stringContaining("TypeError: x is undefined"),
    ]);
  });

  it("network badge = count of status >= 400 or failed", () => {
    render(<Panels recording={makeRecording(events)} view={view()} tab={3} />);
    const tab = screen.getByRole("tab", { name: /Network/ });
    expect(within(tab).getByTestId("tab-badge").textContent).toBe("3");
    expect(within(screen.getByRole("tab", { name: /Console/ })).getByTestId("tab-badge").textContent).toBe("2");
  });

  it("tabs show the row count in mono; Info and Agent show none", () => {
    render(<Panels recording={makeRecording(events)} view={view()} tab={1} />);
    const count = (name: RegExp) => within(screen.getByRole("tab", { name })).queryByTestId("tab-count")?.textContent;
    expect(count(/Console/)).toBe("5 rows");
    expect(count(/Network/)).toBe("4 rows");
    expect(count(/Info/)).toBeUndefined();
  });

  it('a search with no match says so, and "Clear filter" brings the rows back', () => {
    render(<Panels recording={makeRecording(events)} view={view(10_000)} tab={2} />);
    fireEvent.change(screen.getByPlaceholderText("Filter console"), { target: { value: "zzz" } });
    expect(screen.getByText(/No messages match the filter\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(within(screen.getByRole("list", { name: "Console" })).getAllByRole("listitem")).toHaveLength(5);
  });

  it("click a network row opens the drawer with the response body", () => {
    const seek = vi.fn();
    render(<Panels recording={makeRecording(events)} view={view(0, seek)} tab={3} />);
    const list = screen.getByRole("list", { name: "Network" });
    fireEvent.click(within(list).getByText("/api/save"));
    expect(seek).toHaveBeenCalledWith(700);
    const drawer = screen.getByRole("dialog");
    expect(within(drawer).getByText("Response body")).toBeTruthy();
    expect(within(drawer).getByText('"db down"')).toBeTruthy();
    expect(within(drawer).getByText("42")).toBeTruthy();
  });

  it("the drawer closes when the Network tab hides (panels stay mounted)", () => {
    const { rerender } = render(<Panels recording={makeRecording(events)} view={view()} tab={3} />);
    fireEvent.click(within(screen.getByRole("list", { name: "Network" })).getByText("/api/save"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    rerender(<Panels recording={makeRecording(events)} view={view()} tab={2} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("drawer shows a plain line when the body was not captured", () => {
    render(<Panels recording={makeRecording(events)} view={view()} tab={3} />);
    fireEvent.click(within(screen.getByRole("list", { name: "Network" })).getByText("/missing.png"));
    expect(within(screen.getByRole("dialog")).getAllByText("Body not captured (image)").length).toBeGreaterThan(0);
  });

  it("copy as cURL quotes a hostile method, so the shell cannot run it", () => {
    for (const method of ["A|id", "`id`", "$(id)", "A'B"]) {
      const cmd = curlCommand(net(1, { method }) as Extract<RecordingEvent, { type: "network" }>);
      const quoted = `'${method.replace(/'/g, `'\\''`)}'`;
      expect(cmd).toContain(`  -X ${quoted} \\`);
    }
    expect(curlCommand(net(1, { method: "A|id" }) as Extract<RecordingEvent, { type: "network" }>)).not.toMatch(/-X A\|id/);
  });

  it("console badge skips Chrome's duplicate lines for failed requests, the list keeps them", () => {
    const dup: RecordingEvent = {
      t: 701,
      type: "console",
      level: "error",
      text: "Failed to load resource: the server responded with a status of 500",
      source: { url: "http://x.test/api/save", line: 1 },
    };
    render(<Panels recording={makeRecording([...events, dup])} view={view(10_000)} tab={2} />);
    const badge = within(screen.getByRole("tab", { name: /Console/ })).getByTestId("tab-badge");
    expect(badge.textContent).toBe("2");
    expect(badge.getAttribute("aria-label")).toBe("2 errors");
    expect(within(screen.getByRole("list", { name: "Console" })).getAllByRole("listitem")).toHaveLength(6);
  });

  it("badge labels: singular for 1, failed requests on Network", () => {
    render(<Panels recording={makeRecording([events[2]!, events[6]!])} view={view()} tab={1} />);
    expect(within(screen.getByRole("tab", { name: /Console/ })).getByTestId("tab-badge").getAttribute("aria-label")).toBe("1 error");
    expect(within(screen.getByRole("tab", { name: /Network/ })).getByTestId("tab-badge").getAttribute("aria-label")).toBe("1 failed request");
  });

  it("info: the sanitizer report text matches", () => {
    const ex = makeRecording(events, { headers: 3, params: 1, bodyKeys: 2, inputs: 1 });
    expect(redactionText(ex.manifest.sanitizer)).toBe("Redacted: 3 headers, 1 param, 2 body keys, 1 input");
    render(<Panels recording={ex} view={view()} tab={4} />);
    expect(screen.getByText("Redacted: 3 headers, 1 param, 2 body keys, 1 input")).toBeTruthy();
  });

  it("info: Locale and Time zone rows show only when set", () => {
    const ex = makeRecording(events);
    const { unmount } = render(<Panels recording={ex} view={view()} tab={4} />);
    expect(screen.queryByText("Locale")).toBeNull();
    expect(screen.queryByText("Time zone")).toBeNull();
    unmount();
    const de = { ...ex, manifest: { ...ex.manifest, env: { ...ex.manifest.env, locale: "de-DE", timezone: "Europe/Berlin" } } };
    render(<Panels recording={de} view={view()} tab={4} />);
    expect(screen.getByText("Locale").nextElementSibling?.textContent).toBe("de-DE");
    expect(screen.getByText("Time zone").nextElementSibling?.textContent).toBe("Europe/Berlin");
  });

  it("copy as cURL keeps redacted values redacted", () => {
    const e = net(1, {
      method: "POST",
      url: "http://x.test/api?token=[redacted]",
      reqHeaders: { authorization: "[redacted]", "content-type": "application/json" },
      reqBody: `{"pw":"[redacted]","name":"it's"}`,
    }) as Extract<RecordingEvent, { type: "network" }>;
    expect(curlCommand(e)).toBe(
      [
        "curl 'http://x.test/api?token=[redacted]' \\",
        "  -X 'POST' \\",
        "  -H 'authorization: [redacted]' \\",
        "  -H 'content-type: application/json' \\",
        `  --data-raw '{"pw":"[redacted]","name":"it'\\''s"}'`,
      ].join("\n"),
    );
  });
});
