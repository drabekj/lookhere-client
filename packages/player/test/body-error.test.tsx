import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { Panels } from "../src/panels/Panels";
import { scrollToSection } from "../src/panels/NetworkDrawer";
import { statusText } from "../src/panels/network";
import { stepEvidence } from "../src/player/steps";
import { makeRecording, net, view } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

const rsc = '0:{"a":"$@1","f":"","b":"x"}\n1:{"success":false,"error":null,"reason":"The currency \\"EUR\\" is not available in the current Channel"}';
const events: RecordingEvent[] = [
  net(600, { url: "http://x.test/de/product/kb?_rsc=1", resBody: '{"error":null,"ok":true}' }),
  net(700, { url: "http://x.test/de/product/kb", method: "POST", mimeType: "text/x-component", resBody: rsc }),
  net(800, { url: "http://x.test/de/cart?_rsc=2" }),
];

describe("2xx with an error in the body", () => {
  it("statusText says so", () => {
    expect(statusText(events[1] as never)).toBe("200 - error in body");
    expect(statusText(events[0] as never)).toBe("200");
  });

  it("the row is red with a tag, the Network badge counts it, Errors lists only it", () => {
    render(<Panels recording={makeRecording(events)} view={view()} tab={3} />);
    expect(within(screen.getByRole("tab", { name: /Network/ })).getByTestId("tab-badge").getAttribute("aria-label")).toBe("1 failed request");
    const list = screen.getByRole("list", { name: "Network" });
    expect(within(list).getAllByText("error in body")).toHaveLength(1);
    fireEvent.click(screen.getByRole("radio", { name: "Errors" }));
    const rows = within(screen.getByRole("list", { name: "Network" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("/de/product/kb")]);
  });

  it("the detail shows the status, the message, and marks the error line of the body", () => {
    render(<Panels recording={makeRecording(events)} view={view()} tab={3} />);
    fireEvent.click(within(screen.getByRole("list", { name: "Network" })).getByText("/de/product/kb").closest("button")!);
    const drawer = screen.getByRole("dialog");
    expect(within(drawer).getByText("200 - error in body")).toBeTruthy();
    expect(within(drawer).getByText('The currency "EUR" is not available in the current Channel')).toBeTruthy();
    const hot = drawer.querySelectorAll("[data-hot]");
    expect(hot).toHaveLength(1);
    expect(hot[0]!.textContent).toContain('1:{"success":false');
  });

  it("a step with it gets the failed request badge", () => {
    expect(stepEvidence({ fromMs: 650, toMs: 750 }, events, "http://x.test/").failedRequests).toBe(1);
  });
});

describe("scrollToSection", () => {
  // A box of 100px with sections at 0, 80, 160, 240; content 300px: max scroll 200.
  function box(): { box: HTMLElement; target: HTMLElement } {
    const b = document.createElement("div");
    const tops = [0, 80, 160, 240];
    const secs = tops.map((y) => {
      const d = document.createElement("details");
      d.getBoundingClientRect = () => ({ top: y - b.scrollTop }) as DOMRect;
      b.appendChild(d);
      return d;
    });
    b.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    Object.defineProperty(b, "scrollHeight", { value: 300 });
    Object.defineProperty(b, "clientHeight", { value: 100 });
    return { box: b, target: secs[3]! };
  }

  it("never stops part-way into a section when the target is near the end", () => {
    const { box: b, target } = box();
    scrollToSection(b, target);
    // 240 is out of reach (max 200): snap to the section at 160, not 200 (which cuts a section).
    expect(b.scrollTop).toBe(160);
  });

  it("scrolls to the target when it can", () => {
    const { box: b } = box();
    const secs = b.querySelectorAll("details");
    scrollToSection(b, secs[1] as HTMLElement);
    expect(b.scrollTop).toBe(80);
  });
});
