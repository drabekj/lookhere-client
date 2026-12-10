import { describe, expect, it, vi } from "vitest";
import { handleShortcut, type ShortcutContext } from "../src/player/shortcuts";

function ctx(over: Partial<ShortcutContext> = {}): ShortcutContext {
  return {
    t: 2000,
    duration: 10000,
    marks: [1000, 5000, 9000],
    seek: vi.fn(),
    toggle: vi.fn(),
    pause: vi.fn(),
    setTab: vi.fn(),
    ...over,
  };
}

function key(k: string, target: EventTarget = document.body, extra: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra });
  Object.defineProperty(e, "target", { value: target });
  return e;
}

describe("shortcuts", () => {
  it('shortcuts: "m" at t=2000 with marks [1000, 5000, 9000] seeks to 5000; ignored when the target is an input', () => {
    const c = ctx();
    expect(handleShortcut(key("m"), c)).toBe(true);
    expect(c.seek).toHaveBeenCalledWith(5000);

    const c2 = ctx();
    const input = document.createElement("input");
    expect(handleShortcut(key("m", input), c2)).toBe(false);
    expect(c2.seek).not.toHaveBeenCalled();
  });

  it("shift+m goes to the previous mark, j/l jump 5 s, , and . step one frame", () => {
    const c = ctx();
    handleShortcut(key("M", document.body, { shiftKey: true }), c);
    expect(c.seek).toHaveBeenLastCalledWith(1000);
    handleShortcut(key("j"), c);
    expect(c.seek).toHaveBeenLastCalledWith(0);
    handleShortcut(key("l"), c);
    expect(c.seek).toHaveBeenLastCalledWith(7000);
    handleShortcut(key(","), c);
    expect(c.seek).toHaveBeenLastCalledWith(1960);
    handleShortcut(key("."), c);
    expect(c.seek).toHaveBeenLastCalledWith(2040);
  });

  it("space toggles, k pauses, 1-5 change the tab, modifiers are ignored", () => {
    const c = ctx();
    handleShortcut(key(" "), c);
    expect(c.toggle).toHaveBeenCalledOnce();
    handleShortcut(key("k"), c);
    expect(c.pause).toHaveBeenCalledOnce();
    handleShortcut(key("3"), c);
    expect(c.setTab).toHaveBeenCalledWith(3);
    expect(handleShortcut(key("m", document.body, { metaKey: true }), c)).toBe(false);
  });

  it("focus guard: space on a button, keys in a menu, slider or tablist, textarea, contenteditable, handled events", () => {
    const c = ctx();
    const button = document.createElement("button");
    expect(handleShortcut(key(" ", button), c)).toBe(false);
    expect(handleShortcut(key("Enter", button), c)).toBe(false);
    const roleButton = document.createElement("div");
    roleButton.setAttribute("role", "button");
    expect(handleShortcut(key(" ", roleButton), c)).toBe(false);
    expect(c.toggle).not.toHaveBeenCalled();
    // Other keys on a plain button still work (focus often stays on a clicked button).
    expect(handleShortcut(key("m", button), c)).toBe(true);

    // Menus and lists own every key (type-ahead).
    for (const role of ["menu", "listbox"]) {
      const host = document.createElement("div");
      host.setAttribute("role", role);
      const inner = document.createElement("span");
      host.append(inner);
      expect(handleShortcut(key(" ", inner), c), role).toBe(false);
      expect(handleShortcut(key("l", inner), c), role).toBe(false);
    }
    // Sliders and tabs own Space/Enter only.
    for (const role of ["slider", "tablist", "tab"]) {
      const el = document.createElement("div");
      el.setAttribute("role", role);
      expect(handleShortcut(key(" ", el), c), role).toBe(false);
    }
    expect(c.toggle).not.toHaveBeenCalled();
    // The player's own scrubber keeps every shortcut.
    const scrubber = document.createElement("div");
    scrubber.setAttribute("data-lookhere-scrubber", "");
    const thumb = document.createElement("span");
    thumb.setAttribute("role", "slider");
    scrubber.append(thumb);
    expect(handleShortcut(key(" ", thumb), c)).toBe(true);
    expect(c.toggle).toHaveBeenCalledOnce();
    // A keyboard-focused tick button next to the scrubber owns Space (no toggle).
    const row = document.createElement("div");
    row.setAttribute("data-lookhere-scrubber", "");
    const tick = document.createElement("button");
    tick.setAttribute("data-tick", "mark");
    row.append(tick);
    expect(handleShortcut(key(" ", tick), c)).toBe(false);
    expect(c.toggle).toHaveBeenCalledOnce();

    expect(handleShortcut(key("m", document.createElement("textarea")), c)).toBe(false);
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.append(editable);
    expect(handleShortcut(key("m", editable), c)).toBe(false);
    editable.remove();

    const done = key("m");
    done.preventDefault();
    const seeks = (c.seek as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(handleShortcut(done, c)).toBe(false);
    expect(c.seek).toHaveBeenCalledTimes(seeks);
  });
});

describe("dock shortcuts", () => {
  it("`d` toggles the dock and `s` the scope; unset handlers leave the key alone", () => {
    const dock = vi.fn();
    const scope = vi.fn();
    const c = ctx({ dock, scope });
    expect(handleShortcut(key("d"), c)).toBe(true);
    expect(handleShortcut(key("S"), c)).toBe(true);
    expect(dock).toHaveBeenCalledTimes(1);
    expect(scope).toHaveBeenCalledTimes(1);
    expect(handleShortcut(key("d"), ctx())).toBe(false);
    expect(handleShortcut(key("s"), ctx())).toBe(false);
  });
});
