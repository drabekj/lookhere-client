import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { Panels } from "../src/panels/Panels";
import { isFirstParty } from "../src/panels/network";
import { makeRecording, net, view } from "./fixtures";
import { useLayoutMocks } from "./virtual";

useLayoutMocks();

function onPage(url: string, events: RecordingEvent[]) {
  const ex = makeRecording(events);
  ex.manifest.env.url = url;
  return ex;
}

const events: RecordingEvent[] = [
  net(100, { url: "https://app.acme.test/api/ok" }),
  net(200, { url: "https://app.acme.test/api/save", status: 500 }),
  net(300, { url: "https://api.acme.test/v1/x", status: 404 }),
  net(400, { url: "https://www.googletagmanager.com/gtm.js", status: undefined, failed: "net::ERR_CONNECTION_REFUSED" }),
  net(500, { url: "https://app.getbeamer.com/push", status: 403 }),
  net(600, { url: "https://cdn.other.test/a.js" }),
];

describe("network first-party", () => {
  it("isFirstParty: same host, subdomains and same site are first-party; other hosts are not", () => {
    const page = "https://app.acme.test/queues/1";
    expect(isFirstParty("https://app.acme.test/api", page)).toBe(true);
    expect(isFirstParty("https://eu.app.acme.test/api", page)).toBe(true);
    expect(isFirstParty("https://api.acme.test/api", page)).toBe(true);
    expect(isFirstParty("https://www.googletagmanager.com/gtm.js", page)).toBe(false);
    expect(isFirstParty("https://acme.test.evil.com/", page)).toBe(false);
    // Two-part public suffixes: shop.example.co.uk and cdn.other.co.uk are different sites.
    expect(isFirstParty("https://cdn.other.co.uk/x", "https://shop.example.co.uk/")).toBe(false);
    expect(isFirstParty("https://api.example.co.uk/x", "https://shop.example.co.uk/")).toBe(true);
    // IPs and localhost: exact host only (port ignored).
    expect(isFirstParty("http://127.0.0.1:9000/x", "http://127.0.0.1:4173/")).toBe(true);
    expect(isFirstParty("http://10.0.0.1/x", "http://127.0.0.1:4173/")).toBe(false);
    // Page not http(s): everything is first-party.
    expect(isFirstParty("https://www.googletagmanager.com/gtm.js", "about:blank")).toBe(true);
    // Request URL that is not http(s) (data:, blob:): first-party.
    expect(isFirstParty("data:image/png;base64,xx", page)).toBe(true);
  });

  it("network badge counts first-party errors only", () => {
    render(<Panels recording={onPage("https://app.acme.test/", events)} view={view()} tab={1} />);
    const tab = screen.getByRole("tab", { name: /Network/ });
    expect(within(tab).getByTestId("tab-badge").textContent).toBe("2");
  });

  it("network badge counts all errors when the page is not http(s)", () => {
    render(<Panels recording={onPage("about:blank", events)} view={view()} tab={1} />);
    const tab = screen.getByRole("tab", { name: /Network/ });
    expect(within(tab).getByTestId("tab-badge").textContent).toBe("4");
  });

  it('"Hide third-party" is on by default, hides those rows with an "N hidden" hint, and can be turned off', () => {
    render(<Panels recording={onPage("https://app.acme.test/", events)} view={view(10_000)} tab={3} />);
    const toggle = screen.getByRole("checkbox", { name: "Hide third-party" }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    const rows = () => within(screen.getByRole("list", { name: "Network" })).getAllByRole("listitem");
    expect(rows()).toHaveLength(3);
    expect(screen.getByText("3 hidden")).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    expect(rows()).toHaveLength(6);
    expect(screen.queryByText("3 hidden")).toBeNull();
    // The badge does not change with the toggle.
    expect(within(screen.getByRole("tab", { name: /Network/ })).getByTestId("tab-badge").textContent).toBe("2");
  });

  it("no toggle when every request is first-party", () => {
    render(<Panels recording={onPage("about:blank", events)} view={view(10_000)} tab={3} />);
    expect(screen.queryByRole("checkbox", { name: "Hide third-party" })).toBeNull();
    expect(within(screen.getByRole("list", { name: "Network" })).getAllByRole("listitem")).toHaveLength(6);
  });
});
