import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { agentText } from "@lookhere/format/browser";
import { Header } from "../src/player/Header";
import { CopyMenu } from "../src/player/CopyMenu";
import { AgentPanel } from "../src/panels/AgentPanel";
import { createSource } from "../src/lib/source";
import { TooltipProvider } from "../src/ui/tooltip";
import { AGENT_PROMPTS, promptWithCli, promptWithData } from "../src/agentPrompts";
import { makeRecording } from "./fixtures";

const recording = makeRecording([]);
const FIRST = AGENT_PROMPTS[0]!;
const URL_ = "https://example.test/r/abc";

let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
/** The text of the n-th clipboard write. */
const copied = (n: number): string => writeText.mock.calls[n]?.[0] ?? "";
beforeEach(() => {
  writeText = vi.fn((_text: string) => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});
afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
});

function header(errorCount: number) {
  return (
    <TooltipProvider>
      <Header manifest={recording.manifest} durationMs={1000} errorCount={errorCount} dark={false} onToggleTheme={() => {}} />
    </TooltipProvider>
  );
}

describe("Header slots", () => {
  it("renders both slots empty, start before the wordmark", () => {
    const { container } = render(header(0));
    const start = container.querySelector("[data-lh-slot=start]")!;
    const end = container.querySelector("[data-lh-slot=end]")!;
    for (const slot of [start, end]) {
      expect(slot.childNodes).toHaveLength(0);
      expect(slot.className).toContain("empty:hidden");
    }
    expect(start.nextElementSibling?.getAttribute("data-slot")).toBe("wordmark");
  });

  it("a node a host puts in the end slot stays after a re-render", () => {
    const { container, rerender } = render(header(0));
    const node = document.createElement("button");
    node.textContent = "Host button";
    container.querySelector("[data-lh-slot=end]")!.appendChild(node);
    rerender(header(3));
    expect(screen.getByText("3 errors")).toBeTruthy();
    expect(container.querySelector("[data-lh-slot=end]")!.firstChild).toBe(node);
  });
});

/** Opens the copy menu and selects the item with this name. */
function pick(name: string) {
  fireEvent.keyDown(screen.getByRole("button", { name: /Cop(y|ied) for agent/ }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

describe("CopyMenu source", () => {
  it("without a source, copies the same text as before", async () => {
    render(<CopyMenu recording={recording} />);
    pick("Copy data for agent");
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(agentText(recording)));
    pick(FIRST.title);
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(promptWithData(FIRST, recording)));
  });

  it("with resolveSource, resolves again on each copy (a revoked link is never copied twice)", async () => {
    const urls = [URL_, "https://example.test/r/new"];
    const resolveSource = vi.fn(() => Promise.resolve(urls.shift()!));
    render(<CopyMenu recording={recording} resolveSource={resolveSource} />);
    pick("Copy data for agent");
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(copied(0)).toContain(URL_);
    expect(copied(0)).toContain(agentText(recording));
    pick(FIRST.title);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(copied(1)).toContain("https://example.test/r/new");
    expect(resolveSource).toHaveBeenCalledTimes(2);
  });

  it("with ClipboardItem, writes in the same click and gives the text as a promise", async () => {
    let done!: (url: string) => void;
    const resolveSource = () => new Promise<string>((r) => (done = r));
    const items: Record<string, Promise<Blob>>[] = [];
    class FakeItem {
      constructor(public data: Record<string, Promise<Blob>>) {
        items.push(data);
      }
    }
    const write = vi.fn(async (list: FakeItem[]) => {
      await list[0]!.data["text/plain"];
    });
    vi.stubGlobal("ClipboardItem", FakeItem);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText, write },
      configurable: true,
    });
    try {
      render(<CopyMenu recording={recording} resolveSource={resolveSource} />);
      pick("Copy data for agent");
      expect(write).toHaveBeenCalledTimes(1);
      done(URL_);
      const blob = await items[0]!["text/plain"]!;
      expect(await blob.text()).toContain(URL_);
      await waitFor(() => expect(screen.getByRole("button", { name: /Copied for agent/ })).toBeTruthy());
      expect(writeText).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("without resolveSource, writes a plain string even where ClipboardItem exists (the file export)", async () => {
    const write = vi.fn(async () => {});
    vi.stubGlobal("ClipboardItem", class {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText, write },
      configurable: true,
    });
    try {
      render(<CopyMenu recording={recording} source="file.lookhere.html" />);
      pick("Copy data for agent");
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(copied(0)).toContain("file.lookhere.html");
      expect(write).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows Copy failed when the clipboard refuses", async () => {
    writeText.mockImplementation(() => Promise.reject(new Error("denied")));
    const old = document.execCommand;
    document.execCommand = vi.fn(() => false);
    try {
      render(<CopyMenu recording={recording} />);
      pick("Copy data for agent");
      await waitFor(() => expect(screen.getByRole("button", { name: /Copy failed/ })).toBeTruthy());
    } finally {
      document.execCommand = old;
    }
  });

  it("a static source wins over resolveSource", async () => {
    const resolveSource = vi.fn(() => Promise.resolve(URL_));
    render(<CopyMenu recording={recording} source="https://example.test/r/static" resolveSource={resolveSource} />);
    pick("Copy data for agent");
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(copied(0)).toContain("https://example.test/r/static");
    expect(resolveSource).not.toHaveBeenCalled();
  });

  it("when resolveSource fails, copies the text with the recording id", async () => {
    render(<CopyMenu recording={recording} resolveSource={() => Promise.reject(new Error("no"))} />);
    pick("Copy data for agent");
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(agentText(recording)));
    expect(agentText(recording)).toContain("Recording id: ex_test");
  });
});

describe("AgentPanel source", () => {
  it("without resolveSource, copies the same text as before", async () => {
    render(<AgentPanel recording={recording} source="file.lookhere.html" />);
    fireEvent.click(screen.getAllByRole("button", { name: "Copy with CLI" })[0]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(promptWithCli(FIRST, "file.lookhere.html")));
  });

  it("with resolveSource, the CLI copy uses the resolved URL; resolves on each copy", async () => {
    const resolveSource = vi.fn(() => Promise.resolve(URL_));
    render(<AgentPanel recording={recording} source="ex_test" resolveSource={resolveSource} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Copy with CLI" })[0]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(promptWithCli(FIRST, URL_)));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy commands" })));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(copied(1)).toContain(URL_);
    expect(resolveSource).toHaveBeenCalledTimes(2);
  });

  it("when resolveSource fails, the CLI copy uses the recording id", async () => {
    render(<AgentPanel recording={recording} source="ex_test" resolveSource={() => Promise.reject(new Error("no"))} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Copy with CLI" })[0]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(promptWithCli(FIRST, "ex_test")));
  });
});

describe("createSource", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("gives the url and fires lookhere-source with the detail a host page reads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ url: URL_, created: true }), {
            status: 200,
          }),
      ),
    );
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener("lookhere-source", on);
    try {
      expect(await createSource("/x/share-link")).toBe(URL_);
      expect(seen).toEqual([{ url: URL_, created: true }]);
    } finally {
      window.removeEventListener("lookhere-source", on);
    }
  });

  it("created is false when the answer does not say true; no event on a failed request", async () => {
    const answers = [new Response(JSON.stringify({ url: URL_ })), new Response("{}", { status: 500 })];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answers.shift()!),
    );
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener("lookhere-source", on);
    try {
      await createSource("/x");
      await expect(createSource("/x")).rejects.toThrow("HTTP 500");
      expect(seen).toEqual([{ url: URL_, created: false }]);
    } finally {
      window.removeEventListener("lookhere-source", on);
    }
  });
});

describe("Header meta layout", () => {
  const OLD_META =
    "text-muted-foreground flex min-w-0 shrink-[2] items-center gap-x-4 gap-y-1 text-xs leading-4 whitespace-nowrap max-[899px]:order-last max-[899px]:basis-full max-[899px]:flex-wrap";
  const meta = (c: HTMLElement) => c.querySelector("h1")!.nextElementSibling as HTMLElement;
  afterEach(() => document.documentElement.classList.remove("lh-hosted"));

  it("without a host: the old classes, problems after the site (as in the file export)", () => {
    const { container } = render(header(2));
    const el = meta(container);
    expect(el.className).toBe(OLD_META);
    expect(el.lastElementChild!.textContent).toBe("2 errors");
  });

  it("on a host page (lh-hosted): one clipped row, problems first", () => {
    document.documentElement.classList.add("lh-hosted");
    const { container } = render(header(2));
    const el = meta(container);
    expect(el.className).toContain("overflow-hidden");
    expect(el.className).toContain("min-[900px]:h-4");
    expect(el.firstElementChild!.textContent).toBe("2 errors");
  });
});
