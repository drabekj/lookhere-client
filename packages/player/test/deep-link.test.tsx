import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { LookHerePlayer } from "../src/LookHerePlayer";
import { Panels } from "../src/panels/Panels";
import { nearestAt, parseDeepLink } from "../src/player/deepLink";
import { makeRecording, net, view } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();
beforeEach(() => localStorage.clear());

describe("parseDeepLink", () => {
  it("reads seconds and a tab id", () => {
    expect(parseDeepLink("#t=100&tab=network")).toEqual({ t: 100_000, tab: "network" });
    expect(parseDeepLink("t=99.81")).toEqual({ t: 99_810 });
  });

  it("reads m:ss, a trailing s, a tab number and any case", () => {
    expect(parseDeepLink("#t=1:40&tab=3")).toEqual({ t: 100_000, tab: "network" });
    expect(parseDeepLink("#t=12s&tab=Console")).toEqual({ t: 12_000, tab: "console" });
  });

  it("reads scope=all", () => {
    expect(parseDeepLink("#t=4&tab=network&scope=all")).toEqual({ t: 4000, tab: "network", all: true });
    expect(parseDeepLink("#scope=step")).toEqual({});
  });

  it("leaves out bad values", () => {
    expect(parseDeepLink("#t=abc&tab=nope")).toEqual({});
    expect(parseDeepLink("#t=-5&tab=9")).toEqual({});
    expect(parseDeepLink("")).toEqual({});
  });
});

describe("nearestAt", () => {
  const items = [{ t: 100, bad: false }, { t: 300, bad: false }, { t: 500, bad: true }];
  it("returns the item nearest in time", () => {
    expect(nearestAt(items, 290)).toBe(items[1]);
    expect(nearestAt(items, 10_000)).toBe(items[2]);
    expect(nearestAt([], 5)).toBeUndefined();
  });
  it("on a tie, a failed item wins", () => {
    expect(nearestAt(items, 400, (i) => i.bad)).toBe(items[2]);
    expect(nearestAt(items, 400)).toBe(items[1]);
  });
});

const events: RecordingEvent[] = [
  net(1000, { url: "http://x.test/api/a" }),
  net(4000, { url: "http://x.test/api/cart", method: "POST", resBody: '{"success":false,"reason":"EUR"}' }),
  net(9000, { url: "http://x.test/api/late" }),
];

describe("deep link in the player", () => {
  it("Panels: a pick opens the inline detail on the nearest request, not the modal drawer", () => {
    render(<Panels recording={makeRecording(events)} view={view(4200)} tab={3} pick={{ ms: 4200 }} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    const detail = screen.getByTestId("network-detail");
    expect(within(detail).getAllByText(/\/api\/cart/).length).toBeGreaterThan(0);
    // The picked row is marked in the list, and the list stays in view.
    const row = screen.getByRole("list", { name: "Network" }).querySelector("[data-selected]")!;
    expect(row.textContent).toContain("/api/cart");
  });

  it("Panels: in the inline detail, a row click changes it; expand opens the drawer; close closes it", () => {
    render(<Panels recording={makeRecording(events)} view={view(4200)} tab={3} pick={{ ms: 4200 }} />);
    fireEvent.click(screen.getByText("/api/late").closest("button")!);
    expect(within(screen.getByTestId("network-detail")).getAllByText(/\/api\/late/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open full details" }));
    expect(screen.queryByTestId("network-detail")).toBeNull();
    expect(within(screen.getByRole("dialog")).getAllByText(/\/api\/late/).length).toBeGreaterThan(0);
  });

  it("Panels: closing the inline detail goes back to the drawer on row clicks", () => {
    render(<Panels recording={makeRecording(events)} view={view(4200)} tab={3} pick={{ ms: 4200 }} />);
    fireEvent.click(screen.getByRole("button", { name: "Close details" }));
    expect(screen.queryByTestId("network-detail")).toBeNull();
    fireEvent.click(screen.getByText("/api/a").closest("button")!);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("LookHerePlayer: #t=4.2&tab=network seeks, opens Network and the nearest request inline", () => {
    const { container } = render(<LookHerePlayer recording={makeRecording(events)} media={{}} link={parseDeepLink("#t=4.2&tab=network")} />);
    expect(screen.getByRole("tab", { name: /Network/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    const detail = screen.getByTestId("network-detail");
    expect(within(detail).getAllByText(/\/api\/cart/).length).toBeGreaterThan(0);
    // The body error shows in the detail.
    expect(within(detail).getAllByText(/error in body/).length).toBeGreaterThan(0);
    expect(container.querySelector('[role="slider"]')!.getAttribute("aria-valuenow")).toBe("4200");
  });

  it("LookHerePlayer: scope=all lists the requests of all steps", () => {
    const rec = {
      ...makeRecording(events),
      marks: [
        { id: "m1", atMs: 0, label: "1. Open", author: "Claude" },
        { id: "m2", atMs: 3500, label: "2. Click", author: "Claude" },
        { id: "m3", atMs: 6000, label: "3. Done", author: "Claude" },
      ],
    };
    const { unmount } = render(<LookHerePlayer recording={rec} media={{}} link={parseDeepLink("#t=4.2&tab=network")} />);
    expect(screen.getByRole("list", { name: "Network" }).querySelectorAll("li").length).toBe(1);
    unmount();
    render(<LookHerePlayer recording={rec} media={{}} link={parseDeepLink("#t=4.2&tab=network&scope=all")} />);
    expect(screen.getByRole("list", { name: "Network" }).querySelectorAll("li").length).toBe(3);
    expect(screen.getByTestId("network-detail")).toBeTruthy();
  });

  it("LookHerePlayer: a tab without network opens that tab and no drawer", () => {
    render(<LookHerePlayer recording={makeRecording(events)} media={{}} link={parseDeepLink("#tab=info")} />);
    expect(screen.getByRole("tab", { name: /Info/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
