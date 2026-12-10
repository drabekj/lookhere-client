import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as browser from "@lookhere/format/browser";

describe("@lookhere/format/browser", () => {
  it("exports the schema and agentText, and no Node io", () => {
    expect(typeof browser.agentText).toBe("function");
    expect(typeof browser.Recording.parse).toBe("function");
    expect("readRecording" in browser).toBe(false);
    for (const f of ["browser.ts", "schema.ts", "agentText.ts", "names.ts", "intro.ts"]) {
      expect(readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")).not.toMatch(/from "node:/);
    }
  });

  it("eventLine: the one-line network style", () => {
    const line = browser.eventLine(
      { t: 4200, type: "network", id: "1", method: "GET", url: "https://x.test/a", status: 500, resourceType: "fetch", durationMs: 12.4, reqHeaders: {}, resHeaders: {} },
      3,
    );
    expect(line).toBe("[0:04 #3] GET https://x.test/a → 500 (fetch, 12ms)");
  });

  it("eventLine: an action shows its label before the selector", () => {
    const sel = 'div:has-text("279 231.68999999994")';
    const withLabel = browser.eventLine({ t: 1000, type: "action", kind: "click", selector: sel, text: "279 231.68999999994", label: "Line Items Sum" }, 2);
    expect(withLabel).toBe(`[0:01 #2] click Line Items Sum (${sel}) "279 231.68999999994"`);
    const plain = browser.eventLine({ t: 1000, type: "action", kind: "click", selector: "#load", text: "Load" }, 2);
    expect(plain).toBe('[0:01 #2] click #load "Load"');
  });

  it("baseName / exportFileName: the title slug, or the id for an empty slug", () => {
    const ex = (title: string) => ({ manifest: { title, id: "ex_01abc" } }) as Parameters<typeof browser.baseName>[0];
    expect(browser.baseName(ex("Save fails: 500!"))).toBe("save-fails-500");
    expect(browser.baseName(ex("!!!"))).toBe("ex_01abc");
    expect(browser.exportFileName(ex("Crème brûlée"))).toBe("creme-brulee.lookhere.html");
  });
});
