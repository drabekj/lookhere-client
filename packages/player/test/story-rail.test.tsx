import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { Comment, RecordingEvent, Mark } from "@lookhere/format/browser";
import { StoryRail } from "../src/player/StoryRail";
import { authorInfo } from "../src/ui/author-chip";
import { stepWindows } from "../src/player/steps";
import { net } from "./fixtures";

const marks: Mark[] = [
  {
    id: "m2",
    atMs: 4000,
    label: "Save the form",
    narration: "The save fails with a 500 and a long explanation.",
    author: "Claude",
    expected: "Saved toast shows",
    actual: "500 error, nothing saved",
  },
  { id: "m1", atMs: 1000, label: "Open the queue", narration: "Open Queue settings.", author: "Claude" },
];
const comments: Comment[] = [
  { id: "c1", atMs: 4500, body: "Seen this before", author: "Ada Lovelace", createdAt: "2026-12-04T00:00:00.000Z" },
  { id: "c3", atMs: 60_000, body: "After the end", author: "Ada Lovelace", createdAt: "2026-12-04T00:00:00.000Z" },
  { id: "c2", body: "General note", author: "Ada Lovelace", createdAt: "2026-12-04T00:00:00.000Z" },
];
const events: RecordingEvent[] = [
  { t: 4100, type: "error", text: "boom" },
  { t: 4200, type: "console", level: "error", text: "bad" },
  net(4300, { status: 500 }),
  { t: 4400, type: "action", kind: "click", selector: "#save" },
];
const authorOf = (a: string) => authorInfo(a, { kind: "agent", name: "Claude" });

const steps = () => screen.getAllByRole("listitem").filter((li) => li.parentElement?.tagName === "OL");

function setup(activeId: string | undefined = "m2", over: Partial<Parameters<typeof StoryRail>[0]> = {}) {
  const seek = vi.fn();
  const onEvidence = vi.fn();
  const utils = render(
    <StoryRail
      windows={stepWindows(marks)}
      comments={comments}
      events={events}
      envUrl="http://x.test/"
      activeId={activeId}
      seek={seek}
      authorOf={authorOf}
      onEvidence={onEvidence}
      {...over}
    />,
  );
  return { seek, onEvidence, ...utils };
}

describe("StoryRail", () => {
  it("numbers the steps in time order, head is just Steps", () => {
    setup();
    expect(screen.getByRole("heading", { name: "Steps" })).toBeTruthy();
    expect(document.querySelector("[data-slot=step-count]")).toBeNull();
    expect(screen.queryByText(/\d+ steps?$/)).toBeNull();
    const items = screen.getAllByRole("listitem").filter((li) => li.closest("ol"));
    expect(items[0]!.textContent).toContain("1Open the queue");
    expect(items[1]!.textContent).toContain("2Save the form");
  });

  it("the active step has aria-current and shows narration, comments and evidence; others show the label only", () => {
    setup("m2");
    const current = screen.getByRole("button", { current: "step" });
    expect(current.textContent).toContain("Save the form");
    expect(screen.getByText("The save fails with a 500 and a long explanation.")).toBeTruthy();
    expect(screen.queryByText("Open Queue settings.")).toBeNull();
    expect(screen.getByText("Seen this before")).toBeTruthy();
    expect(screen.getByRole("button", { name: "2 errors" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 failed request" })).toBeTruthy();
    const chips = within(screen.getByRole("group", { name: "Evidence for this step" })).getAllByRole("button");
    expect(chips.map((c) => c.textContent)).toEqual(["2 errors", "1 failed request"]);
  });

  it("a comment after the end shows in the last step", () => {
    setup("m2");
    expect(screen.getByText("After the end")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Notes" })).queryByText("After the end")).toBeNull();
  });

  it("only non-zero evidence chips; other steps show their chips too", () => {
    setup("m1");
    expect(screen.getByText("Open Queue settings.")).toBeTruthy();
    const [first, second] = steps();
    expect(within(first!).queryByRole("group", { name: "Evidence for this step" })).toBeNull();
    expect(within(second!).getByRole("button", { name: "2 errors" })).toBeTruthy();
  });

  it("errors use the destructive ink, with the count in mono", () => {
    setup();
    const chip = screen.getByRole("button", { name: "2 errors" });
    expect(chip.className).toContain("text-destructive");
    expect(within(chip).getByText("2").className).toContain("font-mono");
  });

  it("a chip on another step seeks to that step first", () => {
    const { seek, onEvidence } = setup("m1");
    fireEvent.click(screen.getByRole("button", { name: "2 errors" }));
    expect(seek).toHaveBeenCalledWith(4000);
    expect(onEvidence).toHaveBeenCalledWith("console");
  });

  it("click seeks and blurs on a mouse click", () => {
    const { seek } = setup();
    const btn = screen.getByText("Open the queue").closest("button")!;
    btn.focus();
    fireEvent.click(btn, { detail: 1 });
    expect(seek).toHaveBeenCalledWith(1000);
    expect(document.activeElement).not.toBe(btn);
  });

  it("keyboard activation keeps focus", () => {
    setup();
    const btn = screen.getByText("Open the queue").closest("button")!;
    btn.focus();
    fireEvent.click(btn, { detail: 0 });
    expect(document.activeElement).toBe(btn);
  });

  it("evidence chips call onEvidence with the tab and do not seek", () => {
    const { seek, onEvidence } = setup();
    fireEvent.click(screen.getByRole("button", { name: "2 errors" }));
    fireEvent.click(screen.getByRole("button", { name: "1 failed request" }));
    expect(onEvidence.mock.calls).toEqual([["console"], ["network"]]);
    expect(seek).not.toHaveBeenCalled();
  });

  it("comments with no time go to Notes", () => {
    setup();
    const notes = screen.getByRole("region", { name: "Notes" });
    expect(within(notes).getByText("General note")).toBeTruthy();
    expect(within(notes).queryByText("Seen this before")).toBeNull();
  });

  it("empty state tells the user to use the timeline", () => {
    setup(undefined, { windows: [], comments: [] });
    expect(screen.getByText(/Use the timeline/)).toBeTruthy();
  });

  it("scrolls only the viewport, and only when the active step is out of view", () => {
    const pageScroll = vi.fn();
    Element.prototype.scrollIntoView = pageScroll;
    const scrollTo = vi.fn();
    Element.prototype.scrollTo = scrollTo as unknown as Element["scrollTo"];
    const rect = (top: number, h: number) => ({ top, bottom: top + h, left: 0, right: 100, width: 100, height: h, x: 0, y: top, toJSON() {} });
    const orig = Element.prototype.getBoundingClientRect;
    let stepTop = 50;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.getAttribute("data-slot") === "scroll-area-viewport") return rect(0, 200) as DOMRect;
      if (this.tagName === "LI" && this.hasAttribute("data-active")) return rect(stepTop, 40) as DOMRect;
      return rect(0, 0) as DOMRect;
    };
    try {
      const props = { windows: stepWindows(marks), comments, events, envUrl: "http://x.test/", seek() {}, authorOf, onEvidence() {} };
      const { rerender } = render(<StoryRail {...props} activeId="m1" />);
      expect(scrollTo).not.toHaveBeenCalled(); // in view
      stepTop = 300;
      rerender(<StoryRail {...props} activeId="m2" />);
      expect(scrollTo).toHaveBeenCalledTimes(1);
      expect(scrollTo.mock.calls[0]![0]).toMatchObject({ top: 140 });
      expect(pageScroll).not.toHaveBeenCalled();
    } finally {
      Element.prototype.getBoundingClientRect = orig;
      // @ts-expect-error cleanup of the jsdom stubs
      delete Element.prototype.scrollIntoView;
      // @ts-expect-error cleanup of the jsdom stubs
      delete Element.prototype.scrollTo;
    }
  });
});

describe("StoryRail labels", () => {
  it('drops a "N. " prefix, any number (intentional change: was only the matching number)', () => {
    const numbered: Mark[] = [
      { id: "a", atMs: 1000, label: "1. Open the queue", author: "Claude" },
      { id: "b", atMs: 4000, label: "3. Not this number", author: "Claude" },
    ];
    setup("a", { windows: stepWindows(numbered) });
    const active = screen.getByRole("button", { current: "step" });
    expect(within(active).getByText("Open the queue")).toBeTruthy();
    expect(screen.getByText("Not this number").className).toContain("line-clamp-2");
  });
});

describe("StoryRail current step", () => {
  it("marks steps as done, current and next, always with the plain number (no check)", () => {
    const three: Mark[] = [...marks, { id: "m3", atMs: 8000, label: "Reload", author: "Claude" }];
    setup("m2", { windows: stepWindows(three) });
    expect(steps().map((li) => li.dataset.state)).toEqual(["done", "current", "next"]);
    expect(document.querySelector("[data-slot=done-check]")).toBeNull();
    expect(steps().map((li) => li.querySelector("[data-slot=step-number]")!.textContent)).toEqual(["1", "2", "3"]);
    expect(steps()[1]!.className).toContain("bg-lookhere-soft");
    // Played and upcoming steps look the same.
    expect(screen.getByText("Open the queue").className).toContain("line-clamp-2");
    expect(screen.getByText("Reload").className).toContain("line-clamp-2");
  });

  it('no "Now:" line; the narration shows in 3 lines max, current step only', () => {
    setup("m2");
    expect(screen.queryByText(/Now:/)).toBeNull();
    expect(screen.getByText("The save fails with a 500 and a long explanation.").className).toContain("line-clamp-3");
    expect(screen.queryByText("Open Queue settings.")).toBeNull();
  });

  it('no "N actions" link on any step', () => {
    setup("m2");
    expect(screen.queryByRole("button", { name: /\baction/ })).toBeNull();
    expect(document.querySelector("[data-evidence=actions]")).toBeNull();
  });

  it("a step with nothing to show has no detail", () => {
    setup("m2");
    expect(steps()[0]!.querySelector("[data-slot=step-detail]")).toBeNull();
  });

  it("a red error link shows on a step that is not current", () => {
    setup("m1");
    const chip = within(steps()[1]!).getByRole("button", { name: "2 errors" });
    expect(chip.className).toContain("text-destructive");
  });

  it("shows expected and actual on the step that has them", () => {
    setup("m1");
    const step = steps()[1]!;
    expect(within(step).getByText("Saved toast shows")).toBeTruthy();
    expect(within(step).getByText("500 error, nothing saved").className).toContain("text-destructive");
    expect(within(steps()[0]!).queryByText("Expected")).toBeNull();
  });

  it("no speed hint on a step", () => {
    setup("m2");
    expect(screen.queryByText(/^\d+(\.\d+)?x$/)).toBeNull();
  });
});

describe("StoryRail keyboard", () => {
  const three: Mark[] = [...marks, { id: "m3", atMs: 8000, label: "Reload", author: "Claude" }];
  const stepButton = (i: number) => steps()[i]!.querySelector<HTMLButtonElement>("button")!;

  it("ArrowDown and ArrowUp seek to the next and previous step and move focus", () => {
    const { seek } = setup("m1", { windows: stepWindows(three) });
    stepButton(0).focus();
    fireEvent.keyDown(stepButton(0), { key: "ArrowDown" });
    expect(seek).toHaveBeenLastCalledWith(4000);
    expect(document.activeElement).toBe(stepButton(1));
    fireEvent.keyDown(stepButton(1), { key: "ArrowUp" });
    expect(seek).toHaveBeenLastCalledWith(1000);
    expect(document.activeElement).toBe(stepButton(0));
  });

  it("stops at the ends", () => {
    const { seek } = setup("m1", { windows: stepWindows(three) });
    stepButton(0).focus();
    fireEvent.keyDown(stepButton(0), { key: "ArrowUp" });
    expect(seek).not.toHaveBeenCalled();
  });

  it("from an evidence chip, moves from the current step", () => {
    const { seek } = setup("m2", { windows: stepWindows(three) });
    const chip = screen.getAllByRole("button", { name: "2 errors" })[0]!;
    chip.focus();
    fireEvent.keyDown(chip, { key: "ArrowDown" });
    expect(seek).toHaveBeenLastCalledWith(8000);
  });

  it("from a chip of another step, moves from that step", () => {
    const { seek } = setup("m3", { windows: stepWindows(three) });
    const chip = within(steps()[1]!).getByRole("button", { name: "2 errors" });
    chip.focus();
    fireEvent.keyDown(chip, { key: "ArrowUp" });
    expect(seek).toHaveBeenLastCalledWith(1000);
  });

  it("does not block the arrow key at the ends (the list can still scroll)", () => {
    setup("m1", { windows: stepWindows(three) });
    stepButton(0).focus();
    expect(fireEvent.keyDown(stepButton(0), { key: "ArrowUp" })).toBe(true);
    expect(fireEvent.keyDown(stepButton(0), { key: "ArrowDown" })).toBe(false);
  });

  it("ignores arrows with a modifier", () => {
    const { seek } = setup("m1");
    fireEvent.keyDown(stepButton(0), { key: "ArrowDown", altKey: true });
    expect(seek).not.toHaveBeenCalled();
  });
});

describe("StoryRail summary", () => {
  const summary = { title: "Save fails with 500", intro: "Bug report: Saving Queue settings fails with a 500." };

  it("shows only the sentence (no kind prefix), no kind, author, duration or totals", () => {
    setup("m1", { summary });
    const card = screen.getByRole("region", { name: "Summary" });
    const sentence = within(card).getByText("Saving Queue settings fails with a 500.");
    expect(sentence.className).toContain("text-[15px]");
    expect(card.textContent).not.toContain("Bug");
    expect(within(card).queryByText("Save fails with 500")).toBeNull();
    expect(within(card).queryByText("Claude")).toBeNull();
    expect(card.textContent).not.toMatch(/\d+ s\b/);
    expect(card.textContent).not.toMatch(/\d+ errors?$|failed request/);
    expect(card.querySelectorAll(".text-destructive").length).toBe(1); // only the actual line
  });

  it("falls back to the title, short prefixes stripped too", () => {
    setup("m1", { summary: { title: "Bug: Save fails with 500" } });
    const card = screen.getByRole("region", { name: "Summary" });
    expect(within(card).getByText("Save fails with 500")).toBeTruthy();
  });

  it("shows the last expected / actual pair, actual in destructive ink", () => {
    setup("m1", { summary });
    const card = screen.getByRole("region", { name: "Summary" });
    expect(within(card).getByText("Saved toast shows")).toBeTruthy();
    expect(within(card).getByText("500 error, nothing saved").className).toContain("text-destructive");
  });

  it('"Shown in step N" seeks to the step with the pair', () => {
    const { seek } = setup("m1", { summary });
    const link = within(screen.getByRole("region", { name: "Summary" })).getByRole("button", { name: "Shown in step 2" });
    fireEvent.click(link);
    expect(seek).toHaveBeenCalledWith(4000);
  });

  it("no link without a pair", () => {
    const plain: Mark[] = [{ id: "a", atMs: 1000, label: "Open", author: "Claude" }];
    setup("a", { summary, windows: stepWindows(plain) });
    expect(screen.queryByRole("button", { name: /Shown in step/ })).toBeNull();
  });

  it("a step with the same pair as the summary does not repeat it", () => {
    setup("m2", { summary });
    expect(within(steps()[1]!).queryByText("Expected")).toBeNull();
    expect(within(steps()[1]!).queryByText("Saved toast shows")).toBeNull();
  });

  it("a step with a different pair shows it", () => {
    const two: Mark[] = [...marks.filter((m) => m.id !== "m1"), { id: "m1", atMs: 1000, label: "Open the queue", author: "Claude", expected: "List loads", actual: "Spinner forever" }];
    setup("m2", { summary, windows: stepWindows(two) });
    expect(within(steps()[0]!).getByText("List loads")).toBeTruthy();
    expect(within(steps()[0]!).getByText("Spinner forever")).toBeTruthy();
    expect(within(steps()[1]!).queryByText("Saved toast shows")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Summary" })).getByText("Saved toast shows")).toBeTruthy();
  });
});
