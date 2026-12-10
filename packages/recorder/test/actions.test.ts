import type { RecordingEvent } from "@lookhere/format";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { attachActions } from "../src/capture/actions.js";
import { SENSITIVE_RULE } from "../src/capture/actions-listener.js";
import { Clock } from "../src/capture/clock.js";
import {
  DEFAULT_RULES,
  SENSITIVE_AUTOCOMPLETE,
  SENSITIVE_NAME_WORDS,
  Sanitizer,
  isSensitiveInput,
} from "../src/sanitize.js";
import { launchChrome, type LaunchedChrome } from "./chrome.js";
import { startFixture, type Fixture } from "./fixture/server.js";

type ActionEvent = Extract<RecordingEvent, { type: "action" }>;

describe("actions", () => {
  let chrome: LaunchedChrome;
  let fixture: Fixture;
  let browser: Browser;
  let page: Page | undefined;

  beforeAll(async () => {
    [chrome, fixture] = await Promise.all([launchChrome(), startFixture()]);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
  }, 45_000); // > launchChrome 30 s timeout, so it cleans up a stuck start

  afterAll(async () => {
    await browser?.close().catch(() => {});
    await chrome?.close();
    await fixture?.close();
  });

  afterEach(async () => {
    await page?.close().catch(() => {});
    page = undefined;
  });

  /** New page with the actions capture attached. `goto` first: attach to an already loaded document. */
  async function record(opts: { gotoFirst?: boolean } = {}) {
    const context = browser.contexts()[0]!;
    page = await context.newPage();
    if (opts.gotoFirst) await page.goto(fixture.url);
    const cdp: CDPSession = await context.newCDPSession(page);
    const clock = new Clock();
    clock.start();
    const s = new Sanitizer(DEFAULT_RULES);
    const events: RecordingEvent[] = [];
    await attachActions(cdp, clock, (e) => events.push(e), s);
    if (!opts.gotoFirst) await page.goto(fixture.url);
    const actions = () => events.filter((e): e is ActionEvent => e.type === "action");
    return { page, events, actions, s };
  }

  it("click #load -> action {kind:'click', selector:'#load', text:'Load'}", async () => {
    const r = await record();
    await r.page.click("#load");
    const a = await waitFor(() => r.actions().find((e) => e.kind === "click"));
    expect(a).toMatchObject({ kind: "click", selector: "#load", text: "Load" });
    expect(Number.isInteger(a.t)).toBe(true);
    expect(typeof a.x).toBe("number");
    expect(typeof a.y).toBe("number");
  });

  it("attached after the page loaded: click #load is still captured", async () => {
    const r = await record({ gotoFirst: true });
    await r.page.click("#load");
    const a = await waitFor(() => r.actions().find((e) => e.kind === "click"));
    expect(a).toMatchObject({ selector: "#load", text: "Load" });
  });

  it("type 'jan@x.com' in #email -> one input action with value 'jan@x.com'", async () => {
    const r = await record();
    await r.page.locator("#email").pressSequentially("jan@x.com", { delay: 30 });
    const a = await waitFor(() => r.actions().find((e) => e.kind === "input"));
    expect(a).toMatchObject({ kind: "input", selector: "#email", value: "jan@x.com" });
    expect(a.masked).toBeUndefined();
    await delay(800); // longer than the debounce: no second input action comes
    expect(r.actions().filter((e) => e.kind === "input")).toHaveLength(1);
    expect(r.s.report.inputs).toBe(0);
  });

  it("select an option, tick a checkbox -> input actions with control (1.6.0), select text = option text", async () => {
    const r = await record();
    // A string: the test tsconfig has no DOM lib.
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify('<label for="size">Size</label><select id="size"><option value="750">750 ml - 27,99 €</option><option value="500">500 ml - 24,99 €</option></select><label><input type="checkbox" id="gift"> Gift wrap</label>')})`);
    await r.page.selectOption("#size", "500");
    await r.page.check("#gift");
    const sel = await waitFor(() => r.actions().find((e) => e.kind === "input" && e.selector === "#size"));
    expect(sel).toMatchObject({ control: "select", value: "500", text: "500 ml - 24,99 €" });
    const box = await waitFor(() => r.actions().find((e) => e.kind === "input" && e.selector === "#gift"));
    expect(box).toMatchObject({ control: "checkbox", value: "true" });
    expect(box.text).toBeUndefined();
  });

  it("a sensitive <select> (autocomplete cc-exp-month) -> masked, no option text or value", async () => {
    const r = await record();
    await r.page.evaluate(
      `document.body.insertAdjacentHTML("beforeend", ${JSON.stringify('<label for="exp">Expiry month</label><select id="exp" autocomplete="cc-exp-month"><option value="01">01 January</option><option value="07">07 July</option></select>')})`,
    );
    await r.page.selectOption("#exp", "07");
    const a = await waitFor(() => r.actions().find((e) => e.kind === "input" && e.selector === "#exp"));
    expect(a).toMatchObject({ control: "select", value: "•••", masked: true });
    expect(a.text).toBeUndefined();
    expect(JSON.stringify(r.events)).not.toContain("July");
  });

  it("type 'hunter2' in #pw -> value '•••', masked true; no event contains 'hunter2'", async () => {
    const r = await record();
    await r.page.locator("#pw").pressSequentially("hunter2", { delay: 30 });
    await r.page.keyboard.press("Enter");
    const a = await waitFor(() => r.actions().find((e) => e.kind === "input"));
    expect(a).toMatchObject({ kind: "input", selector: "#pw", value: "•••", masked: true });
    const key = await waitFor(() => r.actions().find((e) => e.kind === "keypress"));
    expect(key).toMatchObject({ selector: "#pw", value: "Enter" });
    await delay(800);
    expect(r.s.report.inputs).toBe(1);
    expect(JSON.stringify(r.events)).not.toContain("hunter2");
    // Plain characters are not keypress actions (they would leak what was typed).
    expect(r.actions().filter((e) => e.kind === "keypress")).toHaveLength(1);
  });

  it("the page cannot see the listener", async () => {
    const r = await record();
    await r.page.click("#load");
    await waitFor(() => r.actions().find((e) => e.kind === "click"));
    expect(await r.page.evaluate("typeof window.__lookhereAction")).toBe("undefined");
    expect(await r.page.evaluate("typeof window.__lookhereInstalled")).toBe("undefined");
  });

  it("in-page sensitive rule matches isSensitiveInput for 6 sample inputs", async () => {
    const r = await record();
    const samples = [
      { type: "PASSWORD", name: "x" },
      { type: "email", name: "email", id: "email" },
      { type: "text", autocomplete: "section-a one-time-code" },
      { type: "text", name: "card_number" },
      { type: "text", id: "api-Token" },
      { type: "text", name: "username", autocomplete: "username" },
    ];
    const expected = [true, false, true, true, true, false];
    expect(samples.map((el) => isSensitiveInput(el))).toEqual(expected);
    const inPage = [];
    for (const el of samples) inPage.push(await r.page.evaluate(`(${SENSITIVE_RULE})(${JSON.stringify(el)})`));
    expect(inPage).toEqual(expected);
  });

  it("selector order: data-testid, aria-label, has-text (40 chars), class path (3 levels)", async () => {
    const r = await record();
    const long = "Very long button label ".repeat(4);
    const html = [
      '<button id="a1" data-testid="save-btn">Save</button>',
      '<button aria-label="Close dialog">x</button>',
      `<button>${long}</button>`,
      '<div class="outer"><div class="mid wide"><span class="icon"></span></div></div>',
    ].join("");
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.click('[data-testid="save-btn"]');
    await r.page.click('[aria-label="Close dialog"]');
    await r.page.click("button:has-text('Very long')");
    await r.page.locator("span.icon").dispatchEvent("click");
    const clicks = await waitFor(() => {
      const c = r.actions().filter((e) => e.kind === "click");
      return c.length === 4 && c;
    });
    expect(clicks.map((c) => c.selector)).toEqual([
      '[data-testid="save-btn"]',
      '[aria-label="Close dialog"]',
      `button:has-text("${long.slice(0, 40)}")`,
      "div.outer > div.mid.wide > span.icon",
    ]);
  });

  it("in-page sensitive rule matches isSensitiveInput for every autocomplete token and name word", async () => {
    const r = await record();
    const samples: { type?: string; name?: string; id?: string; autocomplete?: string }[] = [
      { type: "text", name: "username", autocomplete: "username email" },
    ];
    for (const token of SENSITIVE_AUTOCOMPLETE) {
      samples.push({ type: "text", autocomplete: token }, { type: "text", autocomplete: `shipping ${token.toUpperCase()}` });
    }
    for (const word of SENSITIVE_NAME_WORDS) {
      samples.push({ type: "text", name: `user_${word}` }, { type: "text", id: word.toUpperCase() });
    }
    const expected = samples.map((el) => isSensitiveInput(el));
    expect(expected.filter((v) => !v)).toHaveLength(1); // only the "username" sample is not sensitive
    const inPage = await r.page.evaluate(
      `${JSON.stringify(samples)}.map(${SENSITIVE_RULE})`,
    );
    expect(inPage).toEqual(expected);
  });

  it("no typed character leaks through keypress (AltGr, emoji, Ctrl+char in a password field)", async () => {
    const r = await record();
    // Untrusted events reach the listener too, so these give exact key values.
    const keydown = (sel: string, init: Record<string, unknown>) =>
      r.page.evaluate(
        `document.querySelector(${JSON.stringify(sel)}).dispatchEvent(new KeyboardEvent("keydown", ${JSON.stringify({ ...init, bubbles: true })}))`,
      );
    await keydown("#pw", { key: "€", ctrlKey: true, altKey: true }); // AltGr+e
    await keydown("#pw", { key: "@", ctrlKey: true, altKey: true }); // AltGr+v (Czech)
    await keydown("#pw", { key: "😀" });
    await keydown("#pw", { key: "q", ctrlKey: true });
    await keydown("#pw", { key: "ArrowLeft" });
    await keydown("#email", { key: "{", ctrlKey: true, altKey: true });
    await keydown("#email", { key: "😀" });
    await keydown("#email", { key: "ArrowLeft" }); // named key in a normal field: reported
    await keydown("#pw", { key: "Enter" }); // the last one
    await waitFor(() => r.actions().find((e) => e.kind === "keypress" && e.selector === "#pw"));
    await delay(200);
    const keys = r.actions().filter((e) => e.kind === "keypress");
    expect(keys.map((k) => [k.selector, k.value])).toEqual([
      ["#email", "ArrowLeft"],
      ["#pw", "Enter"],
    ]);
    // Look in the event fields (the JSON text itself has "{").
    const fields = r.events.flatMap((e) => Object.values(e).filter((v) => typeof v === "string"));
    for (const ch of ["€", "@", "😀", "{", "q"]) {
      expect(fields.filter((v) => v.includes(ch))).toEqual([]);
    }
  });

  it("Space on a button is reported as Space; Space in a text field is not", async () => {
    const r = await record();
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", '<button data-testid="go">Go</button>')`);
    const keydown = (sel: string) =>
      r.page.evaluate(
        `document.querySelector(${JSON.stringify(sel)}).dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))`,
      );
    await keydown("#email");
    await keydown('[data-testid="go"]');
    const key = await waitFor(() => r.actions().find((e) => e.kind === "keypress"));
    await delay(200);
    expect(key).toMatchObject({ selector: '[data-testid="go"]', value: "Space" });
    expect(r.actions().filter((e) => e.kind === "keypress")).toHaveLength(1);
  });

  it("sensitivity is sticky: a 'show password' toggle does not unmask the value", async () => {
    const r = await record();
    await r.page.locator("#pw").pressSequentially("abc1", { delay: 20 });
    // Toggle inside the debounce time, then type more.
    await r.page.evaluate('document.querySelector("#pw").type = "text"');
    await r.page.locator("#pw").pressSequentially("xyz9", { delay: 20 });
    const first = await waitFor(() => r.actions().find((e) => e.kind === "input"));
    expect(first).toMatchObject({ selector: "#pw", value: "•••", masked: true });
    await delay(600);
    await r.page.locator("#pw").pressSequentially("more", { delay: 20 });
    await r.page.keyboard.press("x"); // a char key in the now-"text" field: still no keypress
    const inputs = await waitFor(() => {
      const i = r.actions().filter((e) => e.kind === "input");
      return i.length === 2 && i;
    });
    expect(inputs[1]).toMatchObject({ selector: "#pw", value: "•••", masked: true });
    expect(r.s.report.inputs).toBe(2);
    const all = JSON.stringify(r.events);
    for (const secret of ["abc1", "xyz9", "more"]) expect(all).not.toContain(secret);
  });

  it("caps: value at 1000 chars, data-testid and aria-label at 100 chars", async () => {
    const r = await record();
    const tid = "t".repeat(150);
    const label = "L".repeat(150);
    const html = `<button data-testid="${tid}">A</button><button aria-label="${label}">B</button>`;
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.click('[data-testid^="ttt"]');
    await r.page.click('[aria-label^="LLL"]');
    await r.page.locator("#email").fill("v".repeat(1500));
    const input = await waitFor(() => r.actions().find((e) => e.kind === "input"));
    expect(input.value).toBe("v".repeat(1000));
    const clicks = r.actions().filter((e) => e.kind === "click");
    expect(clicks.map((c) => c.selector)).toEqual([
      `[data-testid="${"t".repeat(100)}"]`,
      `[aria-label="${"L".repeat(100)}"]`,
    ]);
  });

  it("page.click sends a move, then a click with the button rect", async () => {
    const r = await record();
    const box = (await r.page.locator("#load").boundingBox())!;
    await r.page.click("#load");
    const c = await waitFor(() => r.actions().find((e) => e.kind === "click"));
    const moves = r.actions().filter((e) => e.kind === "move");
    expect(moves.length).toBeGreaterThanOrEqual(1);
    const m = moves[moves.length - 1]!;
    expect(m).toEqual({ t: m.t, type: "action", kind: "move", selector: "", x: c.x, y: c.y });
    expect(m.t).toBeLessThanOrEqual(c.t);
    expect(c.rect).toBeDefined();
    expect(Math.abs(c.rect!.x - box.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(c.rect!.y - box.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(c.rect!.w - box.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(c.rect!.h - box.height)).toBeLessThanOrEqual(1);
  });

  it("moves: at most 1 per 100 ms, the last point of a burst is always sent, no text", async () => {
    const r = await record();
    await r.page.mouse.move(10, 10);
    // 40 steps in about 200 ms, then the pointer stops at 410,210.
    await r.page.mouse.move(410, 210, { steps: 40 });
    const last = await waitFor(() => r.actions().find((e) => e.kind === "move" && e.x === 410 && e.y === 210), 2000);
    const moves = r.actions().filter((e) => e.kind === "move");
    expect(moves.length).toBeLessThan(20);
    // t is the time of the mousemove, not of the post, and a busy machine delays the steps,
    // so check the rate over the whole burst, not each gap. The last one is the stop point.
    const span = moves[moves.length - 1]!.t - moves[0]!.t;
    expect(moves.length).toBeLessThanOrEqual(Math.floor(span / 100) + 3);
    expect(moves[moves.length - 1]).toBe(last);
    for (const m of moves) {
      expect(Object.keys(m).sort()).toEqual(["kind", "selector", "t", "type", "x", "y"]);
      expect(m.selector).toBe("");
    }
  });

  it("trailing move: t is the mousemove time, not the post time", async () => {
    const r = await record();
    await r.page.mouse.move(10, 10); // leading: sent now
    await r.page.mouse.move(300, 300); // inside 100 ms: waits for the timer
    const m = await waitFor(() => r.actions().find((e) => e.kind === "move" && e.x === 300), 2000);
    const first = r.actions().find((e) => e.kind === "move")!;
    // The second move is about 1 step after the first, not 100 ms after it.
    expect(m.t - first.t).toBeLessThan(90);
  });

  it("pagehide sends a pending trailing move", async () => {
    const r = await record();
    await r.page.mouse.move(10, 10);
    await r.page.mouse.move(200, 120);
    await r.page.evaluate('dispatchEvent(new Event("pagehide"))');
    // The binding call comes before the evaluate reply, so no wait is needed.
    expect(r.actions().some((e) => e.kind === "move" && e.x === 200 && e.y === 120)).toBe(true);
  });

  it("input rect is taken when the action fires (after the debounce)", async () => {
    const r = await record();
    await r.page.locator("#email").pressSequentially("ab", { delay: 20 });
    await r.page.evaluate('document.querySelector("#email").style.marginLeft = "300px"');
    const box = (await r.page.locator("#email").boundingBox())!;
    const a = await waitFor(() => r.actions().find((e) => e.kind === "input"));
    expect(Math.abs(a.rect!.x - box.x)).toBeLessThanOrEqual(1);
  });

  it("input has the field rect and no x/y; a password field too (still masked)", async () => {
    const r = await record();
    const box = (await r.page.locator("#pw").boundingBox())!;
    await r.page.locator("#pw").pressSequentially("hunter2", { delay: 20 });
    const a = await waitFor(() => r.actions().find((e) => e.kind === "input"));
    expect(a).toMatchObject({ selector: "#pw", value: "•••", masked: true });
    expect(a.x).toBeUndefined();
    expect(a.y).toBeUndefined();
    expect(Math.abs(a.rect!.x - box.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(a.rect!.w - box.width)).toBeLessThanOrEqual(1);
    expect(JSON.stringify(r.events)).not.toContain("hunter2");
  });

  it("label: a real MUI form field row names the field, not its value or id", async () => {
    const r = await record();
    // Same structure as a real MUI form: label <p> with a "*" span, the schema id, the value.
    const html =
      '<ul><li class="MuiListItem-root"><div class="MuiStack-root">' +
      '<div class="MuiStack-root"><svg class="MuiSvgIcon-root" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"></path></svg></div>' +
      '<div class="MuiBox-root"><div class="MuiStack-root"><p class="MuiTypography-root MuiTypography-body2">Line Items Sum' +
      '<span class="MuiTypography-root MuiTypography-body1">*</span></p>' +
      '<span class="MuiTypography-root MuiTypography-caption">line_items_sum</span></div></div>' +
      '<div class="MuiBox-root"><div class="MuiFormControl-root"><div class="MuiInputBase-root">' +
      '<textarea class="MuiInputBase-input">1 234.56</textarea>' +
      '<fieldset class="MuiOutlinedInput-notchedOutline"><legend><span>&#8203;</span></legend></fieldset>' +
      "</div></div></div></div></li></ul>";
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.locator("div.MuiInputBase-root").dispatchEvent("click");
    await r.page.locator("textarea.MuiInputBase-input").click();
    const clicks = await waitFor(() => {
      const c = r.actions().filter((e) => e.kind === "click");
      return c.length === 2 && c;
    });
    expect(clicks.map((c) => c.label)).toEqual(["Line Items Sum", "Line Items Sum"]);
  });

  it("label: snake_case id only is used when no nicer text exists; value text never", async () => {
    const r = await record();
    const html = '<ul><li><span class="sid">invoice_id</span><div class="c2">12 345.00</div></li></ul>';
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.locator("div.c2").click();
    const a = await waitFor(() => r.actions().find((e) => e.kind === "click"));
    expect(a.label).toBe("invoice_id");
  });

  it("label: above level 1 a bare leaf of another field is not a label", async () => {
    const r = await record();
    const html = '<div class="grp"><span>Acme Corp</span><div class="w"><div class="v3">12.00</div></div></div>';
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.locator("div.v3").click();
    const a = await waitFor(() => r.actions().find((e) => e.kind === "click"));
    expect(a.label).toBeUndefined();
  });

  it("label: a table cell uses its column header, and nothing else", async () => {
    const r = await record();
    const html =
      '<table><thead><tr><th>Item</th><th>Amount</th></tr></thead><tbody><tr><td>Chair</td><td class="amt">12.50</td></tr></tbody></table>' +
      '<table><tbody><tr><td>Name X</td><td class="nohead">7</td></tr></tbody></table>';
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.locator("td.amt").click();
    await r.page.locator("td.nohead").click();
    const clicks = await waitFor(() => {
      const c = r.actions().filter((e) => e.kind === "click");
      return c.length === 2 && c;
    });
    expect(clicks[0]!.label).toBe("Amount");
    expect(clicks[1]!.label).toBeUndefined();
  });

  it("label: contenteditable text is never a label", async () => {
    const r = await record();
    const html =
      '<div class="row4"><div contenteditable="true">Secret Note</div><div class="t4">42</div></div>' +
      '<div class="row5"><span class="label">Notes</span><div id="ce5" contenteditable="true"></div></div>';
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.locator("div.t4").click();
    await r.page.locator("#ce5").pressSequentially("Private words", { delay: 20 });
    const c = await waitFor(() => r.actions().find((e) => e.kind === "click"));
    const i = await waitFor(() => r.actions().find((e) => e.kind === "input"));
    expect(c.label).toBeUndefined();
    expect(i.label).toBe("Notes");
  });

  it("label: aria-labelledby skips ids that are or contain the element", async () => {
    const r = await record();
    const html =
      '<div id="self1" aria-labelledby="self1 lbl1">99</div><span id="lbl1">Real Name</span>' +
      '<div id="wrap2"><span>Wrap text</span><button id="b2" aria-labelledby="wrap2 lbl2">OK</button></div><span id="lbl2">Ok label</span>';
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.click("#self1");
    await r.page.click("#b2");
    const clicks = await waitFor(() => {
      const c = r.actions().filter((e) => e.kind === "click");
      return c.length === 2 && c;
    });
    expect(clicks.map((c) => c.label)).toEqual(["Real Name", "Ok label"]);
  });

  it("label: the scan stops after 500 nodes", async () => {
    const r = await record();
    const row = (cls: string, n: number) =>
      `<div class="${cls}"><div class="filler">${"<i></i>".repeat(n)}</div><span>Far Label</span><div class="t">5</div></div>`;
    const html = row("few", 10) + row("many", 600);
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.locator("div.few > div.t").click();
    await r.page.locator("div.many > div.t").click();
    const clicks = await waitFor(() => {
      const c = r.actions().filter((e) => e.kind === "click");
      return c.length === 2 && c;
    });
    expect(clicks[0]!.label).toBe("Far Label");
    expect(clicks[1]!.label).toBeUndefined();
  });

  it("label: <label for> input gets its label (click and input)", async () => {
    const r = await record();
    const html =
      '<label for="vendor">Vendor name:</label><input id="vendor" type="text" />' +
      '<label>Country <select id="cty"><option>Germany</option></select></label>';
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.locator("#vendor").click();
    await r.page.locator("#vendor").pressSequentially("Acme", { delay: 20 });
    const c = await waitFor(() => r.actions().find((e) => e.kind === "click"));
    const i = await waitFor(() => r.actions().find((e) => e.kind === "input"));
    expect(c.label).toBe("Vendor name");
    expect(i.label).toBe("Vendor name");
    // Label text without the option text inside it.
    await r.page.locator("#cty").dispatchEvent("click");
    const sel = await waitFor(() => r.actions().find((e) => e.kind === "click" && e.selector === "#cty"));
    expect(sel.label).toBe("Country");
  });

  it("label: aria-label and placeholder; a button keeps its text", async () => {
    const r = await record();
    const html =
      '<input id="q" aria-label="Search docs" /><input id="ph" placeholder="Due date" />' +
      '<button id="go">Go now</button>';
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.click("#q");
    await r.page.click("#ph");
    await r.page.click("#go");
    const clicks = await waitFor(() => {
      const c = r.actions().filter((e) => e.kind === "click");
      return c.length === 3 && c;
    });
    expect(clicks[0]!.label).toBe("Search docs");
    expect(clicks[1]!.label).toBe("Due date");
    expect(clicks[2]!.text).toBe("Go now");
    expect(clicks[2]!.label === undefined || clicks[2]!.label === "Go now").toBe(true);
  });

  it("label: a password field never gets its value as label", async () => {
    const r = await record();
    const html = '<div class="box"><input id="secret2" type="password" /></div>';
    await r.page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)})`);
    await r.page.locator("#secret2").pressSequentially("Hunter Two", { delay: 20 });
    await r.page.click("#secret2");
    const i = await waitFor(() => r.actions().find((e) => e.kind === "input"));
    const c = await waitFor(() => r.actions().find((e) => e.kind === "click"));
    expect(i.label).toBeUndefined();
    expect(c.label).toBeUndefined();
    expect(JSON.stringify(r.events)).not.toContain("Hunter Two");
  });

  it("scroll steps of 300 px (merged events on a busy page) -> 3 ticks per step, times in order", async () => {
    const r = await record();
    await r.page.evaluate('document.body.style.height = "5000px"');
    await r.page.evaluate(`new Promise((done) => {
      let i = 0;
      const step = () => { window.scrollTo(0, ++i * 300); if (i < 3) setTimeout(step, 40); else done(); };
      step();
    })`);
    const a = await waitFor(() => r.actions().find((e) => e.kind === "scroll" && e.y === 900), 3000);
    // First event (at 300) = tick 0, then 3 per 300 px step.
    expect(a.ticks).toHaveLength(7);
    for (let i = 1; i < a.ticks!.length; i++) expect(a.ticks![i]).toBeGreaterThanOrEqual(a.ticks![i - 1]!);
    expect(a.ticks!.at(-1)).toBe(a.durMs);
  });

  it("smooth scroll -> one scroll action per gesture, at its start, with ticks every 100 px", async () => {
    const r = await record();
    await r.page.evaluate('document.body.style.height = "5000px"');
    // In the page, so the gaps between scroll events stay well under 150 ms.
    await r.page.evaluate(`new Promise((done) => {
      let i = 0;
      const step = () => { window.scrollTo(0, ++i * 100); if (i < 10) setTimeout(step, 20); else done(); };
      step();
    })`);
    const a = await waitFor(() => r.actions().find((e) => e.kind === "scroll" && e.y === 1000), 3000);
    expect(a).toMatchObject({ selector: "window", x: 0, fromX: 0, fromY: 0 });
    expect(a.ticks?.length).toBe(10);
    expect(a.ticks?.[0]).toBe(0);
    expect(a.durMs).toBeGreaterThan(0);
    expect(a.ticks!.at(-1)).toBeLessThanOrEqual(a.durMs!);
    await delay(300);
    expect(r.actions().filter((e) => e.kind === "scroll")).toHaveLength(1);
  });
});

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error("waitFor: timed out");
    await delay(20);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
