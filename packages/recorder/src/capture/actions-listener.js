// In-page action listener, as source text. Chrome runs it in the isolated world "lookhere",
// so the page's own JS cannot see it or the binding it calls. Kept as strings (not functions
// + toString) so no build step can change the code that runs in the page.

/**
 * Copy of `isSensitiveInput` (src/sanitize.ts) for the page. Takes the same
 * `{type, name, id, autocomplete}` object. test/actions.test.ts keeps the two in sync.
 */
export const SENSITIVE_RULE = String.raw`function (el) {
  var AUTOCOMPLETE = ["one-time-code", "cc-number", "cc-csc", "cc-exp", "cc-exp-month", "cc-exp-year", "current-password", "new-password"];
  var NAME = /pass|otp|card|cvv|cvc|ssn|secret|token/i;
  if (String(el.type || "").toLowerCase() === "password") return true;
  var ac = String(el.autocomplete || "").toLowerCase().split(/\s+/);
  for (var i = 0; i < ac.length; i++) if (AUTOCOMPLETE.indexOf(ac[i]) >= 0) return true;
  return NAME.test(el.name || "") || NAME.test(el.id || "");
}`;

/**
 * Reports `{kind, selector, text?, label?, value?, masked?, x?, y?, rect?, ts}` as JSON to the binding.
 * `ts` is epoch ms of the user action (for `input`: the last keystroke).
 * x/y and rect are CSS px; the recorder scales them to video px.
 * `move`: at most 1 per 100 ms, the last point of a burst is always sent (trailing edge).
 * `scroll`: one action per gesture per scroll target, posted at the gesture end, with ts = start.
 * The 12 px distance rule is applied in the recorder, after scaling (MoveFilter in actions.ts).
 */
export const ACTIONS_LISTENER = String.raw`(function (isSensitive) {
  if (globalThis.__lookhereInstalled) return;
  globalThis.__lookhereInstalled = true;

  var INPUT_DEBOUNCE_MS = 500;
  var GESTURE_GAP_MS = 150;
  var GESTURE_MAX_MS = 3000;
  var TICK_PX = 100;
  var TICKS_MAX = 40;
  var MOVE_MS = 100;
  var TEXT_MAX = 40;
  var ATTR_MAX = 100;
  var VALUE_MAX = 1000;
  var PATH_LEVELS = 3;
  var MASK = "\u2022\u2022\u2022";
  var TARGETS = "a,button,input,select,textarea,label,summary,[role=button],[role=link]," +
    "[role=menuitem],[role=tab],[role=checkbox],[role=option],[data-testid]";
  var FIELDS = { INPUT: 1, TEXTAREA: 1, SELECT: 1 };
  var MODIFIERS = { Shift: 1, Control: 1, Alt: 1, AltGraph: 1, Meta: 1, CapsLock: 1, Fn: 1 };
  // Named keys: Enter, Tab, ArrowDown, F5... Not characters, not emoji (surrogate pairs).
  var NAMED = /^[A-Z][a-zA-Z0-9]+$/;
  // The only keys reported from a sensitive field.
  var SENSITIVE_KEYS = { Enter: 1, Escape: 1, Tab: 1 };
  // Keys that scroll the page: holding one must not split its scroll gesture.
  var SCROLL_KEYS = { ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, PageUp: 1, PageDown: 1,
    Home: 1, End: 1, " ": 1 };

  // Look the binding up on each call, so the listener works even if the binding comes later.
  function post(a, ts) {
    a.ts = ts;
    var send = globalThis.__lookhereAction;
    if (typeof send !== "function") return;
    try { send(JSON.stringify(a)); } catch (e) {}
  }

  function clean(s) { return String(s || "").replace(/\s+/g, " ").trim(); }
  function cut(s) { return s.length > TEXT_MAX ? s.slice(0, TEXT_MAX) : s; }
  function quote(s) { return '"' + s.replace(/["\\]/g, "\\$&") + '"'; }
  function tag(el) { return el.tagName.toLowerCase(); }
  function attr(el, name) { return String(el.getAttribute(name) || "").slice(0, ATTR_MAX); }

  // Sticky: once an element was sensitive, it stays sensitive (a "show password" toggle
  // flips type to text, but later values must stay masked).
  var sensitiveEls = new WeakSet();
  function isSensitiveEl(el) {
    if (sensitiveEls.has(el)) return true;
    var yes = isSensitive({
      type: el.type || "",
      name: el.getAttribute("name") || "",
      id: el.id || "",
      autocomplete: el.getAttribute("autocomplete") || "",
    });
    if (yes) sensitiveEls.add(el);
    return yes;
  }

  function textOf(el) {
    if (FIELDS[el.tagName]) return "";
    return cut(clean(el.innerText !== undefined ? el.innerText : el.textContent));
  }

  // label: the field or control name, for captions. Never a field value.
  var LABEL_MIN = 2;
  var LABEL_MAX = 40;
  var LABEL_LEVELS = 5;
  var LABEL_NODES = 500; // for all levels together, keeps a click on a big page cheap
  var LABELISH = "label,legend,dt,th,h1,h2,h3,h4,h5,h6,[class*=label i],[class*=title i]";
  var LABELISH_CHILDREN = 3; // more children: a container, not a label
  var SNAKE = /^[a-z0-9]+(?:_[a-z0-9]+)+$/;

  // Trims, drops zero-width spaces and a trailing "*" (required) and ":".
  function labelText(s) { return clean(String(s || "").replace(/[\u200B-\u200D\uFEFF]/g, "")).replace(/[\s*:]+$/, ""); }

  // 2-40 chars, has letters, not mostly digits or punctuation (a value like "279 231.68").
  function goodLabel(s) {
    if (s.length < LABEL_MIN || s.length > LABEL_MAX) return false;
    var chars = s.replace(/\s/g, "");
    var letters = (chars.match(/\p{L}/gu) || []).length;
    return letters > 0 && letters * 2 >= chars.length;
  }

  // Fields and contenteditable hold what the user typed: never read them for a label.
  function isField(n) { return !!FIELDS[n.tagName] || n.isContentEditable; }

  // Text of node, without the text of fields under it (no select option text).
  function textNoFields(node) {
    var out = "";
    for (var c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) out += c.data;
      else if (c.nodeType === 1 && !isField(c)) out += " " + textNoFields(c);
    }
    return out;
  }

  // Only the text nodes right under n: "Line Items Sum" of <p>Line Items Sum<span>*</span></p>.
  function ownText(n) {
    var out = "";
    for (var c = n.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) out += c.data;
    return out;
  }

  // aria-labelledby text. Skips a node that is el or holds el (its text has el's text).
  function byIds(ids, el) {
    var out = [];
    String(ids || "").split(/\s+/).forEach(function (id) {
      var n = id && document.getElementById(id);
      if (n && !n.contains(el)) out.push(textNoFields(n));
    });
    return out.join(" ");
  }

  // A label candidate in n, or "". Own text of an element with children, label-like
  // elements, and at level 1 also a bare leaf (a sibling of el).
  function candidate(n, lv) {
    var kids = n.childElementCount;
    var t = kids > 0 ? labelText(ownText(n)) : "";
    if (!goodLabel(t) && kids <= LABELISH_CHILDREN && n.matches(LABELISH)) t = labelText(textNoFields(n));
    if (!goodLabel(t) && lv === 1 && kids === 0) t = labelText(n.textContent);
    return goodLabel(t) ? t : "";
  }

  // Scans up to 5 ancestor levels with one node budget. Each level skips the part
  // already scanned, fields and contenteditable. A snake_case id only if nothing nicer
  // is on that level.
  function nearLabel(el) {
    var budget = LABEL_NODES;
    var done = el;
    var accept = function (n) { return n === done || isField(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; };
    var cur = el.parentElement;
    for (var lv = 1; cur && lv <= LABEL_LEVELS; lv++, done = cur, cur = cur.parentElement) {
      if (cur === document.body || cur === document.documentElement) break;
      var snake = "";
      var w = document.createTreeWalker(cur, NodeFilter.SHOW_ELEMENT, { acceptNode: accept });
      for (var n = w.nextNode(); n; n = w.nextNode()) {
        if (--budget < 0) return snake || undefined;
        var t = candidate(n, lv);
        if (!t) continue;
        if (!SNAKE.test(t)) return t;
        if (!snake) snake = t;
      }
      if (snake) return snake;
    }
    return undefined;
  }

  // ownTextOfEl: the text the click handler already has ("" for input).
  function labelOf(el, ownTextOfEl) {
    var direct = [
      el.labels && el.labels[0] ? textNoFields(el.labels[0]) : "",
      el.getAttribute("aria-label"),
      byIds(el.getAttribute("aria-labelledby"), el),
      FIELDS[el.tagName] ? el.getAttribute("placeholder") : "",
    ];
    for (var i = 0; i < direct.length; i++) {
      var d = labelText(direct[i]);
      if (goodLabel(d)) return d;
    }
    // Own text like a button's is enough: no need to look around.
    if (ownTextOfEl && goodLabel(labelText(ownTextOfEl))) return undefined;
    // In a table: the column header, or nothing (other cells are values).
    var cell = el.closest("td,th");
    if (cell) {
      var table = cell.closest("table");
      var row = table && table.tHead && table.tHead.rows[0];
      var head = row && row.cells[cell.cellIndex];
      if (!head || head === cell) return undefined;
      var h = labelText(textNoFields(head));
      return goodLabel(h) ? h : undefined;
    }
    return nearLabel(el);
  }

  function path(el) {
    var parts = [];
    for (var cur = el; cur && cur.nodeType === 1 && parts.length < PATH_LEVELS; cur = cur.parentElement) {
      if (cur === document.documentElement) break;
      var p = tag(cur);
      for (var i = 0; i < cur.classList.length && i < 2; i++) p += "." + CSS.escape(cur.classList[i]);
      parts.unshift(p);
    }
    return parts.join(" > ");
  }

  function selectorOf(el) {
    var tid = attr(el, "data-testid");
    if (tid) return "[data-testid=" + quote(tid) + "]";
    if (el.id) return "#" + CSS.escape(el.id.slice(0, ATTR_MAX));
    var label = attr(el, "aria-label");
    if (label) return "[aria-label=" + quote(label) + "]";
    var t = textOf(el);
    if (t) return tag(el) + ":has-text(" + quote(t) + ")";
    return path(el);
  }

  function elementOf(e) {
    var n = e.composedPath ? e.composedPath()[0] : e.target;
    if (n && n.nodeType !== 1) n = n.parentElement;
    return n && n.nodeType === 1 ? n : null;
  }

  // Element box in CSS px. None for the page itself or a hidden element.
  function rectOf(el) {
    if (el === document.documentElement || el === document.body) return undefined;
    var r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return undefined;
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  // input: one action per element, 500 ms after the last change, with the last value.
  var pending = new Map();
  function flushInputs(except) {
    pending.forEach(function (p, el) {
      if (el === except) return;
      clearTimeout(p.timer);
      pending.delete(el);
      p.fire();
    });
  }

  // For the recorder at stop: report inputs still inside their debounce. Lives in the
  // isolated world, so the page cannot call it.
  globalThis.__lookhereFlush = function () { flushInputs(); endScroll(); };

  document.addEventListener("click", function (e) {
    var el = elementOf(e);
    if (!el) return;
    el = el.closest(TARGETS) || el;
    flushInputs();
    endScroll();
    dropMove(); // the click carries the pointer position
    var a = { kind: "click", selector: selectorOf(el), x: Math.round(e.clientX), y: Math.round(e.clientY) };
    var t = textOf(el);
    if (t) a.text = t;
    var lb = labelOf(el, t);
    if (lb) a.label = lb;
    var r = rectOf(el);
    if (r) a.rect = r;
    post(a, Date.now());
  }, true);

  document.addEventListener("input", function (e) {
    var el = elementOf(e);
    if (!el) return;
    var ts = Date.now();
    isSensitiveEl(el); // check now: the type may change before the debounced action fires
    flushInputs(el);
    var prev = pending.get(el);
    if (prev) clearTimeout(prev.timer);
    var fire = function () {
      var a = { kind: "input", selector: selectorOf(el) };
      var lb = labelOf(el, "");
      if (lb) a.label = lb;
      // Here, not per keystroke: getBoundingClientRect forces a layout.
      var box = rectOf(el);
      if (box) a.rect = box;
      var sensitive = isSensitiveEl(el);
      var value;
      if (el.type === "checkbox" || el.type === "radio") value = String(el.checked);
      else if ("value" in el) value = String(el.value);
      else if (el.isContentEditable) value = el.innerText;
      if (sensitive) { a.value = MASK; a.masked = true; }
      else if (value !== undefined) a.value = value.slice(0, VALUE_MAX);
      // Choice controls: the caption says "Selected <option> in <label>" / "Checked <label>".
      if (el.tagName === "SELECT") {
        a.control = "select";
        var opt = el.selectedOptions && el.selectedOptions[0];
        if (opt && !sensitive) a.text = String(opt.textContent || "").replace(/\s+/g, " ").trim().slice(0, VALUE_MAX);
      } else if (el.type === "checkbox" || el.type === "radio") a.control = el.type;
      post(a, ts);
    };
    var p = { fire: fire, timer: 0 };
    p.timer = setTimeout(function () { pending.delete(el); fire(); }, INPUT_DEBOUNCE_MS);
    pending.set(el, p);
  }, true);

  // keypress: named keys (Enter, Escape, Tab, arrows...) and Ctrl/Meta shortcuts only.
  // Characters are left out: they would leak what was typed. Ctrl+Alt+char is AltGr on
  // many layouts (@ { on Czech/German), so it is a typed character too.
  // A sensitive field reports only Enter, Escape and Tab.
  document.addEventListener("keydown", function (e) {
    var k = String(e.key || "");
    if (!k || MODIFIERS[k]) return;
    var scrollKey = e.repeat || SCROLL_KEYS[k];
    var el = elementOf(e) || document.body;
    // Space on a button or link activates it (not a typed character there): report it as "Space".
    if (k === " " && el.closest && el.closest("button,a[href],[role=button],[role=link]")) k = "Space";
    var named = NAMED.test(k);
    if (isSensitiveEl(el)) {
      if (!SENSITIVE_KEYS[k]) return;
    } else if (!named) {
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.ctrlKey && e.altKey) return;
    }
    var key = (e.ctrlKey ? "Control+" : "") + (e.metaKey ? "Meta+" : "") +
      (e.altKey ? "Alt+" : "") + (e.shiftKey && named ? "Shift+" : "") + k;
    flushInputs();
    // Not for a scroll key or a key repeat: the gesture goes on. The session sorts by t at stop.
    if (!scrollKey) endScroll();
    post({ kind: "keypress", selector: selectorOf(el), value: key }, Date.now());
  }, true);

  // scroll: one action per gesture per target. A gesture starts at the first scroll event
  // and goes on while events on the same target come less than 150 ms apart, for 3 s at most.
  // It is posted at its end (or before a click, keypress, flush or pagehide), with ts = start.
  // ticks: ms offsets from the start; 0 first, then one each time the position moved
  // 100 px more (the larger of |dx| and |dy|) since the last tick.
  var gesture = null;
  // Last known position per target, for fromX/fromY. The page itself is keyed by document.
  // Its position at install is known; an element seen for the first time starts at its first event.
  var lastPos = new WeakMap();
  function isPage(t) { return !t || t === document || t === document.documentElement || t === document.body; }
  function posOf(t) {
    return isPage(t) ? { x: Math.round(scrollX), y: Math.round(scrollY) } : { x: Math.round(t.scrollLeft), y: Math.round(t.scrollTop) };
  }
  lastPos.set(document, posOf(document));
  function endScroll() {
    var g = gesture;
    if (!g) return;
    gesture = null;
    clearTimeout(g.timer);
    post({ kind: "scroll", selector: g.selector, x: g.x, y: g.y, fromX: g.fromX, fromY: g.fromY,
      durMs: g.last - g.start, ticks: g.ticks }, g.start);
  }
  // One tick per 100 px, also when one event moved more: a busy page fires one scroll event per
  // frame, so fast steps merge. Then the event gets one tick per 100 px, spread evenly from the
  // last event to this one (the last at this event, as for a single tick).
  function addTicks(g, p, now) {
    var d = Math.max(Math.abs(p.x - g.tickX), Math.abs(p.y - g.tickY));
    var n = Math.min(Math.floor(d / TICK_PX), TICKS_MAX - g.ticks.length);
    if (n < 1) return;
    for (var k = 1; k <= n; k++) g.ticks.push(Math.round(g.last - g.start + ((now - g.last) * k) / n));
    g.tickX = p.x;
    g.tickY = p.y;
  }
  document.addEventListener("scroll", function (e) {
    var t = isPage(e.target) ? document : e.target;
    var now = Date.now();
    var p = posOf(t);
    var g = gesture;
    if (g && (g.target !== t || now - g.last >= GESTURE_GAP_MS || now - g.start >= GESTURE_MAX_MS)) {
      endScroll();
      g = null;
    }
    if (!g) {
      var from = lastPos.get(t) || p;
      g = gesture = { target: t, selector: t === document ? "window" : selectorOf(t), start: now, last: now,
        fromX: from.x, fromY: from.y, x: p.x, y: p.y, tickX: p.x, tickY: p.y, ticks: [0], timer: 0 };
    } else {
      addTicks(g, p, now);
      g.last = now;
      g.x = p.x;
      g.y = p.y;
      clearTimeout(g.timer);
    }
    lastPos.set(t, p);
    g.timer = setTimeout(endScroll, GESTURE_GAP_MS);
  }, { capture: true, passive: true });

  // move: pointer position only (no target, no text). At most 1 per 100 ms; a trailing
  // action keeps the point where the pointer stopped.
  var lastMove = 0;
  var moveTimer = 0;
  var movePt = null;
  function fireMove() {
    moveTimer = 0;
    var p = movePt;
    movePt = null;
    if (!p) return;
    lastMove = Date.now(); // the throttle counts posts
    post({ kind: "move", selector: "", x: p.x, y: p.y }, p.ts); // ts: when the pointer was there
  }
  function dropMove() {
    if (moveTimer) clearTimeout(moveTimer);
    moveTimer = 0;
    movePt = null;
    lastMove = Date.now();
  }
  document.addEventListener("mousemove", function (e) {
    movePt = { x: Math.round(e.clientX), y: Math.round(e.clientY), ts: Date.now() };
    if (moveTimer) return;
    var wait = lastMove + MOVE_MS - Date.now();
    if (wait <= 0) fireMove();
    else moveTimer = setTimeout(fireMove, wait);
  }, { capture: true, passive: true });

  addEventListener("pagehide", function () {
    flushInputs();
    endScroll();
    if (moveTimer) { clearTimeout(moveTimer); fireMove(); }
  }, true);
})(${SENSITIVE_RULE});`;
